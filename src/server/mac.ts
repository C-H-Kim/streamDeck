import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { isSystemAction, systemActions, type Action, type Choice, type Choices, type Deck } from "../deck.js";
import { RequestError } from "./errors.js";

const execute = promisify(execFile);
const compare = new Intl.Collator("ko", { numeric: true, sensitivity: "base" });
const nativeScript = fileURLToPath(new URL("../../native/mac.js", import.meta.url));
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export interface Mac {
  seed(): Promise<Deck>;
  choices(kind: string, path?: string): Promise<Choices>;
  resolve(action: Action): Promise<Action>;
  run(action: Action): Promise<string>;
  icon(kind: "app" | "folder", target: string): Promise<Buffer>;
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

export function createMac(home = homedir(), runFile = execute): Mac {
  const applicationRoots = ["/Applications", "/Applications/Utilities", join(home, "Applications"), "/System/Applications",
    "/System/Applications/Utilities", "/System/Library/CoreServices/Applications"];
  const iconCache = new Map<string, Promise<Buffer>>();
  const iconWorkers = [Promise.resolve(), Promise.resolve(), Promise.resolve(), Promise.resolve()];
  let nextIconWorker = 0;

  async function native(operation: string, ...args: string[]): Promise<string> {
    const { stdout } = await runFile("/usr/bin/osascript", ["-l", "JavaScript", nativeScript, operation, ...args], { timeout: 8000 });
    return stdout.trim();
  }

  async function apps(): Promise<Choice[]> {
    const found = new Map<string, Choice>();
    for (const root of applicationRoots) {
      const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.name.endsWith(".app") || (!entry.isDirectory() && !entry.isSymbolicLink())) continue;
        const path = join(root, entry.name);
        if (entry.isSymbolicLink() && !(await stat(join(path, "Contents", "Info.plist")).catch(() => null))?.isFile()) continue;
        found.set(path, { name: entry.name.slice(0, -4), detail: path, action: { kind: "app", target: path } });
      }
    }
    return [...found.values()].sort((a, b) => compare.compare(a.name, b.name));
  }

  async function folderPath(path: string): Promise<string> {
    if (!isAbsolute(path) || path.includes("\0")) throw new RequestError(400, "폴더 경로가 올바르지 않습니다.");
    const root = await realpath(home);
    const canonical = await realpath(path).catch(() => null);
    if (!canonical || !inside(root, canonical)) throw new RequestError(404, "홈 폴더 안에서 해당 폴더를 찾을 수 없습니다.");
    const info = await stat(canonical).catch(() => null);
    if (!info?.isDirectory()) throw new RequestError(404, "폴더를 찾을 수 없습니다.");
    return canonical;
  }

  function folderChoice(path: string, root: string): Choice {
    return {
      name: basename(path),
      detail: "~/" + relative(root, path),
      action: { kind: "folder", target: path },
    };
  }

  async function choices(kind: string, path?: string): Promise<Choices> {
    if (kind === "app") return { choices: await apps() };
    if (kind === "system") return {
      choices: Object.entries(systemActions).map(([target, name]) => ({ name, detail: "macOS 시스템 동작", action: { kind: "system", target } })),
    };
    if (kind !== "folder") throw new RequestError(400, "동작 유형이 올바르지 않습니다.");
    const root = await realpath(home);
    const current = await folderPath(path ?? home);
    const entries = await readdir(current, { withFileTypes: true }).catch(() => {
      throw new RequestError(403, "이 폴더의 목록을 읽을 수 없습니다.");
    });
    return {
      path: current,
      parent: current === root ? undefined : dirname(current),
      current: folderChoice(current, root),
      choices: entries.filter(entry => entry.isDirectory() && !entry.name.startsWith(".") && !entry.name.endsWith(".app"))
        .sort((a, b) => compare.compare(a.name, b.name)).map(entry => folderChoice(join(current, entry.name), root)),
    };
  }

  async function resolve(action: Action): Promise<Action> {
    if (action.kind === "system" && isSystemAction(action.target)) return action;
    if (action.kind === "folder") return { ...action, target: await folderPath(action.target) };
    if (action.kind === "app") {
      const known = (await apps()).find(choice => choice.action.target === action.target);
      if (known) return known.action;
      throw new RequestError(404, "설치된 앱 목록에서 대상을 찾을 수 없습니다.");
    }
    throw new RequestError(400, "지원하지 않는 동작입니다.");
  }

  function icon(kind: "app" | "folder", target: string): Promise<Buffer> {
    const key = kind + ":" + target;
    const cached = iconCache.get(key);
    if (cached) return cached;
    const worker = nextIconWorker++ % iconWorkers.length;
    const task = iconWorkers[worker].then(async () => {
      const allowed = await resolve({ kind, target });
      const data = Buffer.from(await native("icon", allowed.kind, allowed.target).catch(() => ""), "base64");
      if (!data.subarray(0, pngSignature.length).equals(pngSignature)) {
        throw new RequestError(404, "Mac 아이콘을 가져오지 못했습니다.");
      }
      return data;
    });
    iconWorkers[worker] = task.then(() => undefined, () => undefined);
    if (iconCache.size >= 256) {
      const oldest = iconCache.keys().next().value;
      if (oldest !== undefined) iconCache.delete(oldest);
    }
    iconCache.set(key, task);
    void task.catch(() => { if (iconCache.get(key) === task) iconCache.delete(key); });
    return task;
  }

  async function run(action: Action): Promise<string> {
    const allowed = await resolve(action);
    try {
      if (allowed.kind !== "system") {
        const args = allowed.kind === "app" ? ["-a", allowed.target] : [allowed.target];
        await runFile("/usr/bin/open", args, { timeout: 10_000 });
        return allowed.kind === "app" ? "Mac에서 앱 열기를 요청했습니다." : "Mac에서 폴더 열기를 요청했습니다.";
      }
      if (allowed.target === "lock-screen") {
        await runFile("/usr/bin/osascript", ["-e", 'tell application "System Events" to keystroke "q" using {control down, command down}'], { timeout: 15_000 });
        return "Mac에 화면 잠금을 요청했습니다.";
      }
      const directory = join(home, "Pictures", "Stream Deck Captures");
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const output = join(directory, "Screenshot-" + new Date().toISOString().replaceAll(":", "-"));
      if (allowed.target === "capture-area") {
        const file = output + ".png";
        await runFile("/usr/sbin/screencapture", ["-x", "-i", "-s", file], { timeout: 120_000 });
        const saved = await access(file, constants.R_OK).then(() => true, () => false);
        return saved ? "~/Pictures/Stream Deck Captures에 저장했습니다." : "Mac에서 영역 선택이 취소되었습니다.";
      }
      const count = Number(await native("display-count").catch(() => ""));
      if (!Number.isSafeInteger(count) || count < 1 || count > 64) {
        throw new RequestError(500, "활성 모니터를 확인하지 못했습니다. Mac에 로그인한 상태에서 서버를 실행하세요.");
      }
      const files = Array.from({ length: count }, (_, index) =>
        output + (count === 1 ? "" : "-display-" + (index + 1)) + ".png");
      await runFile("/usr/sbin/screencapture", ["-x", ...files], { timeout: 30_000 });
      const saved = await Promise.all(files.map(file => stat(file).then(info => info.isFile() && info.size > 0, () => false)));
      const savedCount = saved.filter(Boolean).length;
      if (savedCount !== count) {
        throw new RequestError(500, "모니터 " + count + "대 중 " + savedCount + "대의 캡처를 저장했습니다. Mac의 모니터 연결과 화면 기록 권한을 확인하세요.");
      }
      return "모니터 " + count + "대의 캡처를 ~/Pictures/Stream Deck Captures에 저장했습니다.";
    } catch (error) {
      if (error instanceof RequestError) throw error;
      const message = allowed.kind !== "system" ? "Mac에서 대상을 열지 못했습니다." : allowed.target === "lock-screen"
        ? "화면 잠금을 실행하지 못했습니다. Mac의 자동화·손쉬운 사용 권한을 확인하세요."
        : "화면 캡처를 실행하지 못했습니다. Mac의 화면 기록 권한을 확인하세요.";
      throw new RequestError(500, message);
    }
  }

  async function seed(): Promise<Deck> {
    const installed = await apps();
    const listed = ["Safari", "Terminal", "Visual Studio Code"].flatMap((name, index) => {
      const choice = installed.find(candidate => candidate.name === name);
      return choice ? [{ id: "app-" + index, name: name === "Visual Studio Code" ? "VS Code" : name, action: choice.action }] : [];
    });
    const folders = [{ path: "Downloads", name: "다운로드" }, { path: "Documents", name: "문서" }];
    for (const folder of folders) {
      const path = await folderPath(join(home, folder.path)).catch(() => null);
      if (path) listed.push({ id: folder.path.toLowerCase(), name: folder.name, action: { kind: "folder", target: path } });
    }
    for (const id of ["capture-screen", "lock-screen"] as const) {
      listed.push({ id, name: systemActions[id], action: { kind: "system", target: id } });
    }
    return {
      version: 1, revision: 0, categories: [
        { id: "shortcuts", name: "바로가기", entries: listed },
        { id: "system", name: "시스템", entries: Object.entries(systemActions).map(([target, name]) => ({ id: "system-" + target, name, action: { kind: "system", target } })) },
        { id: "work", name: "작업", entries: [] },
      ],
    };
  }

  return { choices, resolve, run, seed, icon };
}
