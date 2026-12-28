import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import type { Weather, WeatherRegion } from "../weather.js";
import { RequestError, isObject } from "./errors.js";
import type { Mac } from "./mac.js";
import { openStore, openWeatherStore } from "./store.js";
import { createRegionSearch, createWeather } from "./weather.js";

const maxBody = 128 * 1024;
const cookieName = "stream_deck_session";
const mime = {
  html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8",
};

export function localAddresses(): string[] {
  return Object.entries(networkInterfaces())
    .filter(([name]) => /^en\d+$/.test(name))
    .sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))
    .flatMap(([, items]) => items ?? [])
    .filter(address => !address.internal && address.family === "IPv4" && !address.address.startsWith("169.254."))
    .map(address => address.address);
}

function response(res: ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

async function bodyOf(req: IncomingMessage): Promise<unknown> {
  if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") {
    throw new RequestError(415, "JSON 요청이 필요합니다.");
  }
  if (Number(req.headers["content-length"]) > maxBody) throw new RequestError(413, "요청이 너무 큽니다.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBody) {
      req.resume();
      throw new RequestError(413, "요청이 너무 큽니다.");
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RequestError(400, "요청 형식이 올바르지 않습니다.");
  }
}

function equal(a: unknown, b: string): boolean {
  if (typeof a !== "string") return false;
  const value = Buffer.from(a);
  const expected = Buffer.from(b);
  return value.length === expected.length && timingSafeEqual(value, expected);
}

export async function createDeckServer(options: {
  mac: Mac; dataFile: string; pairingCode: string;
  weather?: (region: WeatherRegion | null) => Promise<Weather>;
  searchRegions?: (query: unknown) => Promise<WeatherRegion[]>;
}) {
  const { mac, dataFile, pairingCode, weather = createWeather() } = options;
  const directory = dirname(dataFile);
  const searchRegions = options.searchRegions ?? createRegionSearch(join(directory, "kma-regions.json"));
  const [store, weatherStore] = await Promise.all([openStore(dataFile, mac), openWeatherStore(join(directory, "weather.json"))]);
  const token = randomBytes(32).toString("hex");
  let failures: number[] = [];
  let running = false;
  const sources = [
    ["/", mime.html, "../../public/index.html"],
    ["/styles.css", mime.css, "../../public/styles.css"],
    ["/manifest.webmanifest", "application/manifest+json; charset=utf-8", "../../public/manifest.webmanifest"],
    ["/client.js", mime.js, "../web/client.js"],
    ["/deck.js", mime.js, "../deck.js"],
  ];
  const assets = new Map(await Promise.all(sources.map(async ([path, type, file]) => [
    path, { type, content: await readFile(new URL(file, import.meta.url)) },
  ] as const)));

  const server = createServer({ requestTimeout: 15_000 }, (req, res) => {
    void handle(req, res).catch(error => {
      if (res.destroyed || res.writableEnded) return;
      if (error instanceof RequestError) response(res, error.status, { error: error.message });
      else {
        console.error("Stream Deck 요청 실패", error);
        response(res, 500, { error: "Mac 서버에서 요청을 처리하지 못했습니다." });
      }
    });
  });
  server.headersTimeout = 10_000;

  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const address = server.address();
    if (typeof address !== "object" || !address) throw new RequestError(503, "서버를 시작하고 있습니다.");
    const hosts = address.address === "127.0.0.1" ? ["127.0.0.1", "localhost"] : [address.address];
    const host = req.headers.host;
    if (!host || !hosts.some(item => host === item + ":" + address.port || (address.port === 80 && host === item))) {
      throw new RequestError(403, "Mac 서버에 표시된 주소를 사용하세요.");
    }
    const origin = new URL("http://" + host).origin;
    if (!req.url?.startsWith("/") || req.url.startsWith("//")) throw new RequestError(400, "요청 주소가 올바르지 않습니다.");
    const url = new URL(req.url, origin);
    if (url.origin !== origin) throw new RequestError(400, "요청 주소가 올바르지 않습니다.");
    const path = url.pathname;
    const asset = assets.get(path);
    if (asset && req.method === "GET") {
      res.writeHead(200, { "Content-Type": asset.type });
      res.end(asset.content);
      return;
    }
    if (!path.startsWith("/api/")) throw new RequestError(404, "페이지를 찾을 수 없습니다.");
    if (req.method === "POST" && req.headers.origin !== origin) throw new RequestError(403, "현재 페이지에서 요청을 다시 보내세요.");

    if (path === "/api/pair" && req.method === "POST") {
      const body = await bodyOf(req);
      const now = Date.now();
      failures = failures.filter(at => now - at < 60_000);
      if (failures.length >= 8) throw new RequestError(429, "시도 횟수가 많습니다. 잠시 후 다시 시도하세요.");
      if (!isObject(body) || !equal(body.code, pairingCode)) {
        failures.push(now);
        throw new RequestError(401, "Mac 터미널에 표시된 연결 코드를 확인하세요.");
      }
      res.setHeader("Set-Cookie", cookieName + "=" + token + "; Path=/; HttpOnly; SameSite=Strict");
      response(res, 200, { ok: true });
      return;
    }

    const cookie = req.headers.cookie?.split(";").map(item => item.trim()).find(item => item.startsWith(cookieName + "="));
    if (!equal(cookie?.slice(cookieName.length + 1), token)) {
      throw new RequestError(401, "Mac 서버에 먼저 연결하세요.");
    }
    if (path === "/api/deck" && req.method === "GET") {
      response(res, 200, store.get());
    } else if (path === "/api/weather" && req.method === "GET") {
      response(res, 200, await weather(weatherStore.get()));
    } else if (path === "/api/weather/region" && req.method === "GET") {
      response(res, 200, { name: weatherStore.get()?.name ?? null });
    } else if (path === "/api/weather/region" && req.method === "POST") {
      const region = await weatherStore.change(await bodyOf(req));
      response(res, 200, { name: region?.name ?? null });
    } else if (path === "/api/weather/search" && req.method === "POST") {
      const body = await bodyOf(req);
      response(res, 200, { regions: await searchRegions(isObject(body) ? body.query : undefined) });
    } else if (path === "/api/deck" && req.method === "POST") {
      response(res, 200, await store.change(await bodyOf(req)));
    } else if (path === "/api/choices" && req.method === "GET") {
      response(res, 200, await mac.choices(url.searchParams.get("kind") ?? "", url.searchParams.get("path") ?? undefined));
    } else if (path === "/api/icon" && req.method === "GET") {
      const kind = url.searchParams.get("kind");
      const target = url.searchParams.get("target");
      if ((kind !== "app" && kind !== "folder") || !target || target.length > 4096 || target.includes("\0")) {
        throw new RequestError(400, "아이콘 대상을 확인하세요.");
      }
      const icon = await mac.icon(kind, target);
      res.writeHead(200, { "Content-Type": "image/png", "Content-Length": icon.length });
      res.end(icon);
    } else if (path === "/api/run" && req.method === "POST") {
      const body = await bodyOf(req);
      if (!isObject(body)) throw new RequestError(400, "실행할 버튼을 선택하세요.");
      const category = store.get().categories.find(item => item.id === body.categoryId);
      const entry = category?.entries.find(item => item.id === body.entryId);
      if (!entry) throw new RequestError(404, "실행할 버튼을 찾을 수 없습니다.");
      if (running) throw new RequestError(409, "앞선 동작이 실행 중입니다.");
      running = true;
      try {
        response(res, 200, { message: await mac.run(entry.action) });
      } finally {
        running = false;
      }
    } else {
      throw new RequestError(404, "요청 경로를 찾을 수 없습니다.");
    }
  }

  return server;
}
