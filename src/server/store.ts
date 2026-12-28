import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { maxCategories, maxEntries, maxNameLength, type Action, type Category, type Deck, type Entry } from "../deck.js";
import { RequestError, isObject } from "./errors.js";
import type { Mac } from "./mac.js";
import type { WeatherRegion } from "../weather.js";
import { readWeatherRegion } from "./weather.js";

async function saveSettings(file: string, value: unknown) {
  await mkdir(dirname(file), { mode: 0o700, recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function openWeatherStore(file: string) {
  let region: WeatherRegion | null = null;
  try {
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    if (value !== null) {
      const saved = readWeatherRegion(value);
      if (!saved) throw new Error("Invalid weather region");
      region = saved;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error("날씨 설정을 읽을 수 없습니다. 기존 파일을 보존했습니다. " + file);
    }
  }

  let queue: Promise<unknown> = Promise.resolve();
  function change(body: unknown) {
    const value = isObject(body) ? body.region : undefined;
    const next = value === null ? null : readWeatherRegion(value);
    if (next === undefined) throw new RequestError(400, "검색 결과에서 대체 지역을 선택하세요.");
    const job = queue.then(async () => {
      await saveSettings(file, next);
      region = next;
      return next;
    });
    queue = job.catch(() => undefined);
    return job;
  }

  return { get: () => region, change };
}

function nameOf(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxNameLength) {
    throw new RequestError(400, "이름은 1~" + maxNameLength + "자로 입력하세요.");
  }
  return value.trim();
}

function actionOf(value: unknown): Action {
  if (!isObject(value) || (value.kind !== "app" && value.kind !== "folder" && value.kind !== "system")
    || typeof value.target !== "string" || !value.target || value.target.length > 4096) {
    throw new RequestError(400, "동작과 실행 대상을 확인하세요.");
  }
  return { kind: value.kind, target: value.target };
}

function isId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9-]{1,64}$/.test(id);
}

function uniqueIds(items: { id: string }[]): boolean {
  return new Set(items.map(item => item.id)).size === items.length;
}

function readDeck(value: unknown): Deck {
  if (!isObject(value) || value.version !== 1 || typeof value.revision !== "number"
    || !Number.isSafeInteger(value.revision) || value.revision < 0
    || !Array.isArray(value.categories) || value.categories.length > maxCategories) {
    throw new Error("Invalid deck settings");
  }
  const categories = value.categories.map((category: unknown): Category => {
    if (!isObject(category) || !isId(category.id) || !Array.isArray(category.entries) || category.entries.length > maxEntries) {
      throw new Error("Invalid category");
    }
    const entries = category.entries.map((entry: unknown): Entry => {
      if (!isObject(entry) || !isId(entry.id)) throw new Error("Invalid entry");
      return { id: entry.id, name: nameOf(entry.name), action: actionOf(entry.action) };
    });
    if (!uniqueIds(entries)) throw new Error("Duplicate entry");
    return { id: category.id, name: nameOf(category.name), entries };
  });
  if (!uniqueIds(categories)) throw new Error("Duplicate category");
  return { version: 1, revision: value.revision, categories };
}

function orderedSubset<T extends { id: string }>(items: T[], ids: unknown[]): T[] {
  const byId = new Map(items.map(item => [item.id, item]));
  return ids.map(id => {
    const item = isId(id) ? byId.get(id) : undefined;
    if (!item) throw new RequestError(400, "목록에 없는 항목을 편집할 수 없습니다.");
    byId.delete(item.id);
    return item;
  });
}

export async function openStore(file: string, mac: Mac) {
  let deck: Deck;
  try {
    deck = readDeck(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error("설정 파일을 읽을 수 없습니다. 기존 파일을 보존했습니다. " + file, { cause: error });
    }
    deck = await mac.seed();
  }

  let queue: Promise<unknown> = Promise.resolve();
  function change(body: unknown): Promise<Deck> {
    const job = queue.then(async () => {
      if (!isObject(body) || !isObject(body.change)) throw new RequestError(400, "변경 내용을 확인하세요.");
      if (body.revision !== deck.revision) throw new RequestError(409, "다른 화면에서 설정이 변경되었습니다. 목록을 다시 열어 주세요.");
      const next = structuredClone(deck);
      const command = body.change;
      if (command.type === "addCategory") {
        if (next.categories.length >= maxCategories) throw new RequestError(400, "카테고리 수가 한도에 도달했습니다.");
        const name = nameOf(command.name);
        if (next.categories.some(category => category.name === name)) throw new RequestError(400, "이미 같은 이름의 카테고리가 있습니다.");
        next.categories.push({ id: randomUUID(), name, entries: [] });
      } else if (command.type === "addEntry") {
        const category = next.categories.find(item => item.id === command.categoryId);
        if (!category) throw new RequestError(404, "카테고리를 찾을 수 없습니다.");
        if (category.entries.length >= maxEntries) throw new RequestError(400, "카테고리의 버튼 수가 한도에 도달했습니다.");
        const name = nameOf(command.name);
        const action = await mac.resolve(actionOf(command.action));
        category.entries.push({ id: randomUUID(), name, action });
      } else if (command.type === "edit" && Array.isArray(command.order)) {
        const order = new Map<string, unknown[]>();
        for (const item of command.order) {
          if (!isObject(item) || !isId(item.id) || !Array.isArray(item.entries) || order.has(item.id)) {
            throw new RequestError(400, "편집 순서가 올바르지 않습니다.");
          }
          order.set(item.id, item.entries);
        }
        next.categories = orderedSubset(next.categories, [...order.keys()]).map(category => ({
          ...category, entries: orderedSubset(category.entries, order.get(category.id) ?? []),
        }));
      } else {
        throw new RequestError(400, "알 수 없는 변경 요청입니다.");
      }
      next.revision += 1;
      await saveSettings(file, next);
      deck = next;
      return deck;
    });
    queue = job.catch(() => undefined);
    return job;
  }

  return { get: () => deck, change };
}
