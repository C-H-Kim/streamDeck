import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { LocationFailure, Weather, WeatherRegion } from "../weather.js";
import { isObject, RequestError } from "./errors.js";

import { fetchObservation, forecastGrid, isGrid, type Coordinates, type Grid, type Observation } from "./kma.js";

type Location = ({ status: "ready" } & Coordinates) | { status: LocationFailure };
type WeatherLocation = Extract<Weather, { status: "weatherUnavailable" }>["location"];

const runFile = promisify(execFile);
const helper = fileURLToPath(new URL("../native/Stream Deck Location.app", import.meta.url));

export function readWeatherRegion(value: unknown): WeatherRegion | undefined {
  if (!isObject(value)) return;
  const { name, latitude, longitude, nx, ny } = value;
  if (typeof name !== "string" || !name.trim() || name.trim().length > 200
    || typeof latitude !== "number" || !(Math.abs(latitude) <= 90)
    || typeof longitude !== "number" || !(Math.abs(longitude) <= 180)) return;
  const region = { name: name.trim(), latitude: Number(latitude.toFixed(2)), longitude: Number(longitude.toFixed(2)) };
  if (nx === undefined && ny === undefined) return region;
  if (typeof nx === "number" && typeof ny === "number" && isGrid(nx, ny)) return { ...region, nx, ny };
}

export function createRegionSearch(file: string) {
  let catalog: { region: WeatherRegion; label: string; shortLabel: string; locality: string }[] | undefined;
  const compact = (name: string) => name.normalize("NFKC").toLowerCase().replace(/[\s·,]+/g, "");
  return async (query: unknown): Promise<WeatherRegion[]> => {
    const name = typeof query === "string" ? query.trim() : "";
    if (name.length < 2 || name.length > 80 || !compact(name)) throw new RequestError(400, "지역명을 2~80자로 입력하세요.");
    if (!catalog) {
      try {
        const data: unknown = JSON.parse(await readFile(file, "utf8"));
        if (!Array.isArray(data)) throw new Error("Invalid region catalog");
        catalog = data.flatMap(value => {
          const region = readWeatherRegion(value);
          if (!region) return [];
          const parts = region.name.split(" ");
          const shortName = parts[0].replace(/(?:통합특별시|특별자치도|특별자치시|특별시|광역시|도)$/, "");
          return [{ region, label: compact(region.name), shortLabel: compact([shortName, ...parts.slice(1)].join(" ")),
            locality: compact(parts.at(-1) ?? region.name) }];
        });
      } catch {
        throw new RequestError(503, "Mac에서 npm run weather:regions를 실행해 국내 지역 목록을 설치하세요.");
      }
    }
    const terms = name.normalize("NFKC").toLowerCase().split(/[\s·,]+/).filter(Boolean);
    const fullQuery = compact(name);
    return catalog.filter(({ label, shortLabel }) => terms.every(term => label.includes(term) || shortLabel.includes(term)))
      .sort((a, b) => rank(a) - rank(b))
      .slice(0, 8)
      .map(item => item.region);

    function rank(item: NonNullable<typeof catalog>[number]) {
      if ([item.label, item.shortLabel].includes(fullQuery)) return 0;
      if (item.locality === fullQuery) return 1;
      return item.locality.startsWith(terms.at(-1) ?? "") ? 2 : 3;
    }
  };
}

export async function readKmaKey(): Promise<string | undefined> {
  const configured = process.env.STREAM_DECK_KMA_API_KEY?.trim();
  if (configured) return configured;
  try {
    const { stdout } = await runFile("/usr/bin/security", ["find-generic-password", "-a", userInfo().username,
      "-s", "stream-deck-kma-api-key", "-w"], { timeout: 8000 });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

async function macLocation(prompt: boolean): Promise<Location> {
  const directory = await mkdtemp(join(tmpdir(), "stream-deck-location-"));
  const output = join(directory, "result.json");
  let value: unknown;
  try {
    const launch = prompt ? ["-n", "-W"] : ["-n", "-g", "-W"];
    await runFile("/usr/bin/open", [...launch, "--stdout", output, helper, "--args", prompt ? "--prompt" : "--lookup"], { timeout: 30_000 });
    value = JSON.parse(await readFile(output, "utf8"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  if (isObject(value)) {
    const { status, latitude, longitude } = value;
    if (status === "permission") return { status };
    if (status === "ready" && typeof latitude === "number" && Math.abs(latitude) <= 90
      && typeof longitude === "number" && Math.abs(longitude) <= 180) return { status, latitude, longitude };
  }
  return { status: "unavailable" };
}

export function createWeather({
  apiKey, locate = macLocation, fetchWeather = fetch, now = Date.now,
}: {
  apiKey?: string;
  locate?: (prompt: boolean) => Promise<Location>;
  fetchWeather?: typeof fetch;
  now?: () => number;
} = {}) {
  const locationCache: Cache<Location> = {};
  let current: (Cache<Weather> & { region: WeatherRegion | null }) | undefined;
  const observations = new Map<string, Cache<Observation>>();
  let retryNotBefore = 0;
  let firstLocationLookup = true;

  async function load(region: WeatherRegion | null): Promise<Weather> {
    if (!apiKey) return { status: "keyRequired", reason: "missing" };
    const fix = await cached(locationCache, () => {
      const prompt = firstLocationLookup;
      firstLocationLookup = false;
      return locate(prompt).catch((): Location => ({ status: "unavailable" }));
    }, fix => fix.status === "ready" ? 600_000 : 60_000);
    const macGrid = fix.status === "ready" ? forecastGrid(fix) : undefined;
    if (macGrid) return weatherAt(macGrid, { source: "mac" }, apiKey);
    const reason = fix.status === "ready" ? "unavailable" : fix.status;
    if (!region) return { status: "regionRequired", reason };
    const grid = region.nx !== undefined && region.ny !== undefined ? { nx: region.nx, ny: region.ny } : forecastGrid(region);
    return weatherAt(grid, { source: "fallback", reason }, apiKey);
  }

  async function weatherAt(grid: Grid | undefined, location: WeatherLocation, key: string): Promise<Weather> {
    if (!grid) return { status: "weatherUnavailable", location };
    const time = now();
    const gridKey = `${grid.nx},${grid.ny}`;
    let observation = observations.get(gridKey);
    if (time < retryNotBefore && (!observation?.saved || observation.saved.expiresAt <= time)) {
      return { status: "weatherUnavailable", location };
    }
    if (!observation) {
      for (const [id, entry] of observations) {
        if (!entry.pending && (!entry.saved || entry.saved.expiresAt <= time)) observations.delete(id);
      }
      observation = {};
      observations.set(gridKey, observation);
    }
    const result = await cached(observation, async () => {
      const result = await fetchObservation(grid, key, now(), fetchWeather);
      if (result.status === "throttled") retryNotBefore = Math.max(retryNotBefore, now() + result.retryAfterMs);
      return result;
    }, value => value.status === "unavailable" ? 5 * 60_000 : value.status === "throttled" ? value.retryAfterMs : 10 * 60_000);
    if (result.status === "ready") return { ...result, location };
    if (result.status === "invalidKey") return { status: "keyRequired", reason: "invalid" };
    return { status: "weatherUnavailable", location };
  }

  return (region: WeatherRegion | null) => {
    if (!current || current.region !== region) current = { region };
    return cached(current, () => load(region), weather => weather.status === "ready" && weather.location.source === "mac" ? 600_000 : 60_000);
  };

  function cached<T>(cache: Cache<T>, load: () => Promise<T>, ttl: (data: T) => number): Promise<T> {
    if (cache.saved && now() < cache.saved.expiresAt) return Promise.resolve(cache.saved.data);
    cache.pending ??= load().then(data => {
      cache.saved = { data, expiresAt: now() + ttl(data) };
      return data;
    }).finally(() => { cache.pending = undefined; });
    return cache.pending;
  }
}

type Cache<T> = { saved?: { data: T; expiresAt: number }; pending?: Promise<T> };
