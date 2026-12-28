import { randomInt } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createDeckServer, localAddresses } from "./http.js";
import { createMac } from "./mac.js";
import { createWeather, readKmaKey } from "./weather.js";

if (process.platform !== "darwin") throw new Error("Stream Deck 호스트는 macOS에서 실행하세요.");

const port = Number(process.env.STREAM_DECK_PORT ?? "4180");
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("STREAM_DECK_PORT에는 1~65535 사이의 포트를 입력하세요.");
const addresses = localAddresses();
const host = process.env.STREAM_DECK_HOST ?? addresses[0] ?? "127.0.0.1";
if (!["127.0.0.1", ...addresses].includes(host)) throw new Error("STREAM_DECK_HOST에는 Mac의 Wi-Fi·유선 연결 IPv4 주소 또는 127.0.0.1을 입력하세요.");
const dir = resolve(process.env.STREAM_DECK_DATA_DIR ?? join(homedir(), "Library", "Application Support", "Stream Deck"));
const code = String(randomInt(10000000, 100000000));
const apiKey = await readKmaKey();
const server = await createDeckServer({ mac: createMac(), dataFile: join(dir, "deck.json"), pairingCode: code, weather: createWeather({ apiKey }) });

server.on("error", error => {
  console.error("Stream Deck 서버를 열 수 없습니다.", error.message);
  process.exitCode = 1;
});

server.listen(port, host, () => {
  console.log("Stream Deck");
  console.log("접속 주소  http://" + host + ":" + port);
  if (host === "127.0.0.1") console.log("LAN 주소를 찾지 못했거나 로컬 전용 주소를 지정했습니다.");
  console.log("연결 코드  " + code);
  console.log("설정 경로  " + join(dir, "deck.json"));
  if (!apiKey) console.log("기상청 인증키 설정이 필요합니다. README의 날씨 설정을 확인하세요.");
});
