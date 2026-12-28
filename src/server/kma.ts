import { isObject } from "./errors.js";

export type Coordinates = { latitude: number; longitude: number };
export type Grid = { nx: number; ny: number };
export type Observation = { status: "ready"; temperature: number; code: number | null }
  | { status: "throttled"; retryAfterMs: number }
  | { status: "invalidKey" } | { status: "unavailable" };

export function isGrid(nx: unknown, ny: unknown): boolean {
  return typeof nx === "number" && Number.isInteger(nx) && nx >= 1 && nx <= 149
    && typeof ny === "number" && Number.isInteger(ny) && ny >= 1 && ny <= 253;
}

export function forecastGrid({ latitude, longitude }: Coordinates): Grid | undefined {
  // KMA DFS Lambert conformal conic projection, 5 km grid.
  const radians = Math.PI / 180;
  const radius = 6371.00877 / 5;
  const standard1 = 30 * radians;
  const standard2 = 60 * radians;
  const originLat = 38 * radians;
  const tangent = (lat: number) => Math.tan(Math.PI / 4 + lat / 2);
  const cone = Math.log(Math.cos(standard1) / Math.cos(standard2)) / Math.log(tangent(standard2) / tangent(standard1));
  const scale = tangent(standard1) ** cone * Math.cos(standard1) / cone;
  const originRadius = radius * scale / tangent(originLat) ** cone;
  const pointRadius = radius * scale / tangent(latitude * radians) ** cone;
  const theta = (longitude - 126) * radians * cone;
  const nx = Math.floor(pointRadius * Math.sin(theta) + 43.5);
  const ny = Math.floor(originRadius - pointRadius * Math.cos(theta) + 136.5);
  return isGrid(nx, ny) ? { nx, ny } : undefined;
}

function observationTime(epoch: number) {
  // The portal exposes hourly files. Allow 40 minutes after the observation.
  const kst = new Date(epoch + (9 * 60 - 40) * 60_000).toISOString();
  return { base_date: kst.slice(0, 10).replaceAll("-", ""), base_time: kst.slice(11, 13) + "00" };
}

const service = "https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getUltraSrtNcst";
const keyErrors = new Set(["20", "30", "31", "32"]);
const quotaErrors = new Set(["22", "23"]);

function throttled(response: Response, now: number): Observation {
  const header = response.headers.get("retry-after") ?? "";
  const retryAfterMs = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
  return { status: "throttled", retryAfterMs: Math.max(30 * 60_000, Number.isSafeInteger(retryAfterMs) ? retryAfterMs : 0) };
}

export async function fetchObservation(grid: Grid, key: string, now: number, send: typeof fetch): Promise<Observation> {
  let serviceKey: string;
  try {
    // Normalize the portal's Encoding key before URLSearchParams performs URL encoding.
    serviceKey = decodeURIComponent(key.trim());
  } catch {
    return { status: "invalidKey" };
  }
  if (!serviceKey) return { status: "invalidKey" };

  try {
    for (const age of [0, 3_600_000]) {
      const url = new URL(service);
      url.search = new URLSearchParams({
        serviceKey, pageNo: "1", numOfRows: "16", dataType: "JSON",
        ...observationTime(now - age), nx: String(grid.nx), ny: String(grid.ny),
      }).toString();
      const response = await send(url, { redirect: "error", signal: AbortSignal.timeout(6000) });
      if (response.status === 429) return throttled(response, now);
      const body = await response.text();
      // Gateway errors can arrive as XML or under a separate JSON envelope.
      const xmlCode = body.match(/<returnReasonCode>\s*(\d+)\s*<\/returnReasonCode>/)?.[1];
      let value: unknown;
      try { value = JSON.parse(body); } catch { /* A gateway can also send a non-JSON error. */ }
      const envelope = isObject(value) && isObject(value.response) ? value.response : undefined;
      const gateway = isObject(value) && isObject(value.OpenAPI_ServiceResponse) ? value.OpenAPI_ServiceResponse : undefined;
      const resultCode = xmlCode ?? (gateway && isObject(gateway.cmmMsgHeader) ? String(gateway.cmmMsgHeader.returnReasonCode)
        : envelope && isObject(envelope.header) ? String(envelope.header.resultCode) : "");
      if (quotaErrors.has(resultCode)) return throttled(response, now);
      if (keyErrors.has(resultCode) || response.status === 401 || response.status === 403) return { status: "invalidKey" };
      if (!response.ok) break;
      if (resultCode === "03") continue;
      if (resultCode !== "00" || !envelope || !isObject(envelope.body) || !isObject(envelope.body.items)
        || !Array.isArray(envelope.body.items.item)) break;
      const items = envelope.body.items.item.filter(isObject);
      const temperature = observationNumber(items, "T1H");
      if (temperature === undefined || temperature < -100 || temperature > 80) continue;
      const precipitation = observationNumber(items, "PTY");
      const code = precipitation !== undefined && [0, 1, 2, 3, 5, 6, 7].includes(precipitation) ? precipitation : null;
      return { status: "ready", temperature, code };
    }
  } catch {
    // Never include the upstream URL, service key or response in browser errors or logs.
  }
  return { status: "unavailable" };
}

function observationNumber(items: Record<string, unknown>[], category: string): number | undefined {
  const value = items.find(item => item.category === category)?.obsrValue;
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}
