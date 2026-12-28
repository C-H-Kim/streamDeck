import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { createDeckServer } from "../dist/server/http.js";
import { createMac } from "../dist/server/mac.js";
import { createWeather } from "../dist/server/weather.js";
import { fetchObservation, forecastGrid } from "../dist/server/kma.js";

const origin = "http://127.0.0.1:4180";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jD5sAAAAASUVORK5CYII=", "base64");

function request(server, pathname, { payload, cookie, host = "127.0.0.1:4180", from = origin } = {}) {
  return new Promise(resolve => {
    const req = Object.assign(Readable.from(payload === undefined ? [] : [Buffer.from(JSON.stringify(payload))]), {
      method: payload === undefined ? "GET" : "POST", url: pathname,
      headers: { host, origin: from, cookie, "content-type": "application/json" },
    });
    const headers = new Map();
    const res = {
      setHeader(key, value) { headers.set(key.toLowerCase(), value); },
      writeHead(status, values) {
        this.statusCode = status;
        for (const [key, value] of Object.entries(values)) this.setHeader(key, value);
      },
      end(content) {
        const text = content.toString();
        const type = headers.get("content-type");
        const data = type.includes("application/json") ? JSON.parse(text) : type === "image/png" ? content : text;
        resolve({ status: this.statusCode, headers, data });
      },
    };
    server.emit("request", req, res);
  });
}

async function fixture(t, macOverrides = {}, { weather, searchRegions } = {}) {
  const home = await mkdtemp(join(tmpdir(), "stream-deck-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dataFile = join(home, "data", "deck.json");
  const pairingCode = "12345678";
  const opened = [];
  const cat = { id: "starter", name: "바로가기", entries: [
    { id: "safari", name: "Safari", action: { kind: "app", target: "/Applications/Safari.app" } },
  ] };
  const mac = {
    seed: async () => ({ version: 1, revision: 0, categories: [cat] }),
    choices: async () => ({ choices: [] }),
    resolve: async action => action,
    run: async action => { opened.push(action); return "동작 요청을 처리했습니다."; },
    ...macOverrides,
  };
  async function start() {
    const server = await createDeckServer({ mac, dataFile, pairingCode, weather, searchRegions });
    server.address = () => ({ port: 4180, address: "127.0.0.1", family: "IPv4" });
    return server;
  }
  const server = await start();
  async function pair(target = server) {
    const result = await request(target, "/api/pair", { payload: { code: pairingCode } });
    assert.equal(result.status, 200);
    assert.match(result.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
    return result.headers.get("set-cookie").split(";")[0];
  }
  return { server, dataFile, home, pair, opened, start };
}

test("the web entry point serves and Mac actions require pairing and the dashboard origin", async t => {
  const { server, pair, opened } = await fixture(t);
  const html = await request(server, "/");
  assert.equal(html.status, 200);
  assert.match(html.data, /id="tiles"/);
  assert.match(html.data, /<meta name="apple-mobile-web-app-capable" content="yes">/);
  assert.match(html.data, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  const manifest = await request(server, "/manifest.webmanifest");
  assert.equal(manifest.status, 200);
  assert.match(manifest.headers.get("content-type"), /^application\/manifest\+json/);
  const { display, start_url, scope } = JSON.parse(manifest.data);
  assert.deepEqual({ display, start_url, scope }, { display: "standalone", start_url: "/", scope: "/" });
  assert.equal((await request(server, "/client.js")).status, 200);
  assert.equal((await request(server, "/deck.js")).status, 200);
  assert.equal((await request(server, "/api/deck")).status, 401);
  assert.equal((await request(server, "/api/pair", { payload: { code: "00000000" } })).status, 401);
  const payload = { categoryId: "starter", entryId: "safari", action: { kind: "system", target: "lock-screen" } };
  assert.equal((await request(server, "/api/run", { payload })).status, 401);
  const cookie = await pair();
  assert.equal((await request(server, "/api/run", { payload, cookie, from: "https://another.local" })).status, 403);
  assert.equal((await request(server, "/api/deck", { cookie, host: "another.local:4180" })).status, 403);
  assert.deepEqual(opened, []);
  assert.equal((await request(server, "/api/run", { payload, cookie })).status, 200);
  assert.deepEqual(opened, [{ kind: "app", target: "/Applications/Safari.app" }]);
});

function kmaResponse(temperature = 4.8, precipitation = 0) {
  return Response.json({ response: { header: { resultCode: "00" }, body: { items: { item: [
    { category: "T1H", obsrValue: String(temperature) },
    { category: "PTY", obsrValue: String(precipitation) },
  ] } } } });
}

test("weather requires a key and pairing before location and shares a cached KMA lookup", async t => {
  let now = 0;
  const prompts = [];
  const queries = [];
  const locate = async prompt => {
    prompts.push(prompt);
    return { status: "ready", latitude: 37.563569, longitude: 126.980008 };
  };
  const fetchWeather = async (url, options) => {
    queries.push({ url, options });
    return kmaResponse();
  };
  assert.deepEqual(await createWeather({ locate, fetchWeather })(null), { status: "keyRequired", reason: "missing" });
  const weather = createWeather({ apiKey: "fixture+key=", locate, fetchWeather, now: () => now });
  const { server, pair } = await fixture(t, {}, { weather });
  const path = "/api/weather";
  assert.equal((await request(server, path)).status, 401);
  assert.deepEqual(prompts, []);
  const cookie = await pair();
  const results = await Promise.all([request(server, path, { cookie }), request(server, path, { cookie })]);
  for (const result of results) {
    assert.equal(result.status, 200);
    assert.deepEqual(result.data, { status: "ready", location: { source: "mac" }, temperature: 4.8, code: 0 });
  }
  assert.deepEqual((await request(server, path, { cookie })).data, results[0].data);
  assert.deepEqual(prompts, [true]);
  assert.equal(queries.length, 1);
  const [{ url, options }] = queries;
  assert.equal(url.origin, "https://apis.data.go.kr");
  assert.match(url.pathname, /getUltraSrtNcst$/);
  assert.equal(url.searchParams.get("nx"), "60");
  assert.equal(url.searchParams.get("ny"), "127");
  assert.equal(url.searchParams.get("serviceKey"), "fixture+key=");
  assert.equal(options.redirect, "error");
  now = 9 * 60_000;
  assert.equal((await request(server, path, { cookie })).data.status, "ready");
  assert.equal(queries.length, 1);
  now += 60_000;
  assert.equal((await request(server, path, { cookie })).data.status, "ready");
  assert.equal(queries.length, 2);
});

test("a configured region handles location failures and recovers to the Mac location", async () => {
  let now = 0;
  const prompts = [];
  const coordinates = [];
  const weather = createWeather({
    apiKey: "test", now: () => now,
    locate: async prompt => {
      prompts.push(prompt);
      if (prompts.length === 1) return { status: "permission" };
      if (prompts.length === 2) throw new Error("Location helper timed out");
      return { status: "ready", latitude: 37.563569, longitude: 126.980008 };
    },
    fetchWeather: async url => {
      coordinates.push([url.searchParams.get("nx"), url.searchParams.get("ny")]);
      if (coordinates.length === 2) return Response.json({ error: true });
      return kmaResponse(3.2);
    },
  });

  const region = { name: "Test City", latitude: 37.5, longitude: 127, nx: 61, ny: 128 };
  const other = { ...region, nx: 65 };
  const fallbackLocation = { source: "fallback", reason: "permission" };
  assert.deepEqual(await weather(null), { status: "regionRequired", reason: "permission" });
  assert.deepEqual(await weather(region), { status: "ready", location: fallbackLocation, temperature: 3.2, code: 0 });
  now += 60_000;
  assert.deepEqual(await weather(other), { status: "weatherUnavailable", location: { ...fallbackLocation, reason: "unavailable" } });
  now += 60_000;
  assert.deepEqual(await weather(other), { status: "ready", location: { source: "mac" }, temperature: 3.2, code: 0 });
  assert.deepEqual(prompts, [true, false, false]);
  assert.deepEqual(coordinates, [["61", "128"], ["65", "128"], ["60", "127"]]);
});

test("KMA uses the previous available hour at midnight and handles API authentication failures", async () => {
  const observed = [];
  const result = await fetchObservation({ nx: 60, ny: 127 }, "test", Date.parse("2026-12-28T15:15:00Z"), async url => {
    observed.push([url.searchParams.get("base_date"), url.searchParams.get("base_time")]);
    if (observed.length === 1) return Response.json({ response: { header: { resultCode: "03" } } });
    return kmaResponse(-2.4, 3);
  });
  assert.deepEqual(observed, [["20261228", "2300"], ["20261228", "2200"]]);
  assert.deepEqual(result, { status: "ready", temperature: -2.4, code: 3 });
  const weather = createWeather({
    apiKey: "test", locate: async () => ({ status: "ready", latitude: 37.563569, longitude: 126.980008 }),
    fetchWeather: async () => new Response("<returnReasonCode>30</returnReasonCode>"),
  });
  assert.deepEqual(await weather(null), { status: "keyRequired", reason: "invalid" });
  assert.deepEqual(forecastGrid({ latitude: 37.563569, longitude: 126.980008 }), { nx: 60, ny: 127 });
  assert.equal(forecastGrid({ latitude: 40.71, longitude: -74.01 }), undefined);
});

test("KMA Encoding keys produce the same query as previously saved Decoding keys", async () => {
  const queries = [];
  const read = key => fetchObservation({ nx: 60, ny: 127 }, key, 0, async url => {
    queries.push(url.search);
    assert.equal(url.searchParams.get("serviceKey"), "fixture+/=");
    return kmaResponse();
  });
  assert.equal((await read("fixture%2B%2F%3D")).status, "ready");
  assert.equal((await read("fixture+/=")).status, "ready");
  assert.deepEqual(queries[0], queries[1]);
  assert.match(queries[0], /[?&]serviceKey=fixture%2B%2F%3D&/);
  assert.deepEqual(await read("fixture%2"), { status: "invalidKey" });
  assert.equal(queries.length, 2);
});

test("KMA retries ordinary failures after five minutes and applies quota cooldown across grids", async () => {
  let now = 0;
  let calls = 0;
  const first = { name: "First City", latitude: 37.5, longitude: 127, nx: 60, ny: 127 };
  const second = { ...first, name: "Second City", nx: 61 };
  const weather = createWeather({
    apiKey: "test", now: () => now, locate: async () => ({ status: "permission" }),
    fetchWeather: async () => {
      calls++;
      if (calls === 1) return new Response(null, { status: 503 });
      if (calls === 2) return Response.json({ OpenAPI_ServiceResponse: { cmmMsgHeader: { returnReasonCode: "22" } } }, { status: 403 });
      return kmaResponse();
    },
  });
  assert.equal((await weather(first)).status, "weatherUnavailable");
  now = 4 * 60_000;
  assert.equal((await weather(first)).status, "weatherUnavailable");
  assert.equal(calls, 1);
  now += 60_000;
  assert.equal((await weather(first)).status, "weatherUnavailable");
  assert.equal(calls, 2);
  now += 29 * 60_000;
  assert.equal((await weather(second)).status, "weatherUnavailable");
  assert.equal(calls, 2);
  now += 60_000;
  assert.equal((await weather(second)).status, "ready");
  assert.equal(calls, 3);
  assert.deepEqual(await fetchObservation(first, "test", now, async () => new Response(null, {
    status: 429, headers: { "Retry-After": "3600" },
  })), { status: "throttled", retryAfterMs: 3_600_000 });
});

test("region settings require pairing, find Korean administrative names, persist privately and clear", async t => {
  const first = { name: "서울특별시 종로구 사직동", latitude: 37.57, longitude: 126.97, nx: 60, ny: 127 };
  const second = { name: "부산광역시 동래구 사직제1동", latitude: 35.2, longitude: 129.06, nx: 98, ny: 77 };
  const weather = createWeather({
    apiKey: "test", locate: async () => ({ status: "permission" }),
    fetchWeather: async url => kmaResponse(Number(url.searchParams.get("nx")) / 10),
  });
  const { server, pair, dataFile, start } = await fixture(t, {}, { weather });
  const settingsPath = "/api/weather/region";
  const searchPath = "/api/weather/search";
  assert.equal((await request(server, settingsPath)).status, 401);
  assert.equal((await request(server, settingsPath, { payload: { region: first } })).status, 401);
  assert.equal((await request(server, searchPath, { payload: { query: "사직동" } })).status, 401);
  const cookie = await pair();
  const settings = payload => request(server, settingsPath, { cookie, payload });
  const search = query => request(server, searchPath, { cookie, payload: { query } });
  assert.equal((await request(server, settingsPath, { cookie, payload: { region: first }, from: "https://another.local" })).status, 403);
  assert.deepEqual((await settings()).data, { name: null });
  assert.equal((await search("사직동")).status, 503);
  const directory = dirname(dataFile);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "kma-regions.json"), JSON.stringify([first, second]));
  assert.equal((await search("x")).status, 400);
  assert.deepEqual((await search("서울 종로구 사직동")).data, { regions: [first] });
  assert.deepEqual((await search("서울종로구사직동")).data, { regions: [first] });
  assert.deepEqual((await search("부산 동래구 사직제1동")).data, { regions: [second] });
  assert.deepEqual((await search("일치하지않는 지역")).data, { regions: [] });

  assert.equal((await settings({ region: { ...first, latitude: 100 } })).status, 400);
  assert.deepEqual((await settings({ region: first })).data, { name: first.name });
  const file = join(directory, "weather.json");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), first);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const show = () => request(server, "/api/weather", { cookie });
  assert.deepEqual((await show()).data, { status: "ready", location: { source: "fallback", reason: "permission" }, temperature: 6, code: 0 });
  assert.deepEqual((await settings({ region: second })).data, { name: second.name });
  assert.equal((await show()).data.temperature, 9.8);

  const restarted = await start();
  const newCookie = await pair(restarted);
  assert.deepEqual((await request(restarted, settingsPath, { cookie: newCookie })).data, { name: second.name });
  assert.equal((await request(restarted, "/api/weather", { cookie: newCookie })).data.temperature, 9.8);
  assert.deepEqual((await request(restarted, settingsPath, { cookie: newCookie, payload: { region: null } })).data, { name: null });
  assert.deepEqual((await request(restarted, "/api/weather", { cookie: newCookie })).data, { status: "regionRequired", reason: "permission" });
  assert.equal(JSON.parse(await readFile(file, "utf8")), null);
});

test("concurrent saves reject stale revisions and a new server reloads the edited deck", async t => {
  const { server, dataFile, pair, start } = await fixture(t);
  const cookie = await pair();
  const change = (revision, next) => request(server, "/api/deck", { cookie, payload: { revision, change: next } });
  const saves = await Promise.all([
    change(0, { type: "addCategory", name: "업무" }),
    change(0, { type: "addCategory", name: "미디어" }),
  ]);
  assert.deepEqual(saves.map(result => result.status).sort(), [200, 409]);
  const added = saves.find(result => result.status === 200).data.categories.at(-1);
  const add = name => ({ type: "addEntry", categoryId: added.id, name, action: { kind: "folder", target: "/Documents" } });
  const first = await change(1, add("문서"));
  const second = await change(2, add("다운로드"));
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const [documents, downloads] = second.data.categories[1].entries;
  const ordered = await change(3, { type: "edit", order: [
    { id: added.id, entries: [downloads.id, documents.id] },
    { id: "starter", entries: ["safari"] },
  ] });
  assert.deepEqual(ordered.data.categories[0].entries.map(entry => entry.name), ["다운로드", "문서"]);
  const edited = await change(4, { type: "edit", order: [{ id: added.id, entries: [documents.id] }] });
  assert.equal(edited.status, 200);
  assert.deepEqual(edited.data.categories.map(category => category.name), [added.name]);
  assert.deepEqual(edited.data.categories[0].entries.map(entry => entry.name), ["문서"]);
  const restarted = await start();
  assert.notEqual(await pair(restarted), cookie);
  const restartedCookie = await pair(restarted);
  const saved = await request(restarted, "/api/deck", { cookie: restartedCookie });
  assert.deepEqual(saved.data, edited.data);
  assert.deepEqual(JSON.parse(await readFile(dataFile, "utf8")), edited.data);
});

test("an unreadable settings file is preserved for recovery", async t => {
  const { dataFile, home, start } = await fixture(t);
  await mkdir(join(home, "data"), { recursive: true });
  await writeFile(dataFile, "{ broken");
  await assert.rejects(start(), /기존 파일을 보존했습니다/);
  assert.equal(await readFile(dataFile, "utf8"), "{ broken");
});

test("icon requests require pairing and return a PNG for a validated kind", async t => {
  const resolutions = [];
  const { server, pair } = await fixture(t, {
    icon: async (kind, target) => { resolutions.push([kind, target]); return png; },
  });
  const path = "/api/icon?" + new URLSearchParams({ kind: "app", target: "/Applications/Visual Studio Code.app" });
  assert.equal((await request(server, path)).status, 401);
  const cookie = await pair();
  assert.equal((await request(server, "/api/icon?kind=system&target=lock-screen", { cookie })).status, 400);
  const image = await request(server, path, { cookie });
  assert.equal(image.status, 200);
  assert.deepEqual(image.data, png);
  assert.deepEqual(resolutions, [["app", "/Applications/Visual Studio Code.app"]]);
});

test("macOS dispatch passes a folder as one argument and accepts only known system actions", async t => {
  const home = await mkdtemp(join(tmpdir(), "stream-deck-mac-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const folder = join(home, "폴더 with spaces");
  await mkdir(folder);
  const appRoot = join(home, "Applications");
  const appBundle = join(folder, "Linked Test.app");
  await mkdir(appRoot);
  await mkdir(join(appBundle, "Contents"), { recursive: true });
  await writeFile(join(appBundle, "Contents", "Info.plist"), "bundle fixture");
  const link = join(appRoot, "Linked Test.app");
  await symlink(appBundle, link);
  const calls = [];
  const mac = createMac(home, async (file, args) => {
    calls.push([file, args]);
    if (file === "/usr/sbin/screencapture") await writeFile(args.at(-1), "capture fixture");
    if (args[3] === "icon") return { stdout: png.toString("base64"), stderr: "" };
    return { stdout: "", stderr: "" };
  });
  const listing = await mac.choices("folder");
  assert.deepEqual(listing.choices.map(choice => choice.name).sort(), ["Applications", "폴더 with spaces"]);
  await assert.rejects(mac.resolve({ kind: "folder", target: "/Applications" }), /홈 폴더 안/);
  await assert.rejects(mac.run({ kind: "system", target: "another-command" }), /지원하지 않는 동작/);
  const chosen = listing.choices.find(choice => choice.name === "폴더 with spaces");
  await mac.run(chosen.action);
  assert.deepEqual(calls[0], ["/usr/bin/open", [chosen.action.target]]);
  const apps = await mac.choices("app");
  const linkedApp = apps.choices.find(choice => choice.action.target === link);
  assert.ok(linkedApp);
  await mac.run(linkedApp.action);
  assert.deepEqual(calls[1], ["/usr/bin/open", ["-a", link]]);
  await mac.run({ kind: "system", target: "capture-area" });
  assert.deepEqual(calls[2][1].slice(0, 3), ["-x", "-i", "-s"]);
  await mac.run({ kind: "system", target: "lock-screen" });
  assert.equal(calls[3][0], "/usr/bin/osascript");
  await assert.rejects(mac.icon("folder", "/Applications"), /홈 폴더 안/);
  const icons = await Promise.all([mac.icon("app", link), mac.icon("app", link), mac.icon("folder", chosen.action.target)]);
  assert.deepEqual(icons, [png, png, png]);
  const requests = calls.slice(4).map(([, args]) => args.slice(3)).sort(([_, a], [__, b]) => a.localeCompare(b));
  assert.deepEqual(requests, [
    ["icon", "app", link], ["icon", "folder", chosen.action.target],
  ]);
});

test("full capture supplies one output path per active display and reports missing outputs", async t => {
  const home = await mkdtemp(join(tmpdir(), "stream-deck-displays-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  let screenCount = 2;
  let missingDisplay = false;
  let captureArgs = [];
  const mac = createMac(home, async (file, args) => {
    if (file === "/usr/bin/osascript") {
      assert.equal(args[3], "display-count");
      return { stdout: String(screenCount), stderr: "" };
    }
    assert.equal(file, "/usr/sbin/screencapture");
    captureArgs = args;
    for (const output of args.slice(1, missingDisplay ? -1 : undefined)) await writeFile(output, png);
    return { stdout: "", stderr: "" };
  });
  const action = { kind: "system", target: "capture-screen" };
  assert.match(await mac.run(action), /모니터 2대/);
  assert.equal(captureArgs[0], "-x");
  assert.equal(captureArgs.length, 3);
  assert.match(captureArgs[1], /-display-1\.png$/);
  assert.match(captureArgs[2], /-display-2\.png$/);
  screenCount = 1;
  assert.match(await mac.run(action), /모니터 1대/);
  assert.equal(captureArgs.length, 2);
  assert.doesNotMatch(captureArgs[1], /-display-/);
  screenCount = 3;
  missingDisplay = true;
  await assert.rejects(mac.run(action), /3대 중 2대/);
  screenCount = 0;
  captureArgs = [];
  await assert.rejects(mac.run(action), /활성 모니터/);
  assert.deepEqual(captureArgs, []);
});
