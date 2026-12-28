import { maxNameLength, type Action, type ActionKind, type Category, type Change, type Choices, type Choice, type Deck, type Entry } from "../deck.js";
import type { Weather, WeatherRegion } from "../weather.js";

class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, payload?: object, signal?: AbortSignal): Promise<T> {
  let result: Response;
  try {
    result = await fetch(path, payload ? {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    } : { signal });
  } catch {
    throw new ApiError(0, "Mac 서버에 연결할 수 없습니다.");
  }
  const data = await result.json();
  if (!result.ok) throw new ApiError(result.status, data.error ?? "요청을 처리하지 못했습니다.");
  return data as T;
}

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error("Missing element " + id);
  return node as T;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, classes?: string, label?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (classes) node.className = classes;
  if (label !== undefined) node.textContent = label;
  return node;
}

function button(label: string, onClick?: () => void, classes?: string) {
  const node = el("button", classes, label);
  node.type = "button";
  if (onClick) node.addEventListener("click", onClick);
  return node;
}

function field(label: string, input: HTMLInputElement) {
  const wrapper = el("label", "field", label);
  wrapper.append(input);
  return wrapper;
}

const connection = byId<HTMLButtonElement>("connection");
const connectionLabel = byId("connection-label");
const clock = byId<HTMLTimeElement>("clock");
const clockDate = byId<HTMLTimeElement>("clock-date");
const weatherValue = byId("weather-value");
const weatherStatus = byId("weather-status");
const weatherLocation = byId("weather-location");
const weatherLocationNote = byId("weather-location-note");
const weatherCredit = byId("weather-credit");
const weatherSettings = byId<HTMLButtonElement>("weather-settings");
const deckCount = byId("deck-count");
const deckNote = byId("deck-note");
const categories = byId("categories");
const tiles = byId("tiles");
const addCategory = byId<HTMLButtonElement>("add-category");
const editDeck = byId<HTMLButtonElement>("edit-deck");
const sheet = byId<HTMLDialogElement>("sheet");
const sheetTitle = byId("sheet-title");
const sheetContent = byId("sheet-content");
const sheetFeedback = byId("sheet-feedback");
const closeSheet = byId<HTMLButtonElement>("close-sheet");
const notice = byId("notice");
let deck: Deck | undefined;
let activeId: string | undefined;
let connected = false;
let running = false;
let updating = false;
let refreshing = false;
let sheetKind: "pair" | "category" | "picker" | "edit" | "weather" | undefined;
let noticeTimer = 0;
let weatherRequest: AbortController | undefined;
let nextWeatherAt = 0;

const timeFormat = new Intl.DateTimeFormat("ko-KR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dateFormat = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", weekday: "long" });

function updateClock() {
  const now = new Date();
  const time = timeFormat.format(now);
  const date = dateFormat.format(now);
  if (clock.textContent !== time) clock.textContent = clock.dateTime = time;
  if (clockDate.textContent !== date) {
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    clockDate.textContent = date;
    clockDate.dateTime = `${year}-${month}-${day}`;
  }
}

const weatherLabels: Record<number, string> = {
  0: "강수 없음", 1: "비", 2: "비·눈", 3: "눈", 5: "빗방울", 6: "빗방울·눈날림", 7: "눈날림",
};

function setWeatherText(node: HTMLElement, value: string) {
  if (node.textContent !== value) node.textContent = value;
  node.hidden = !value;
}

function showWeather(message: string, data?: Weather) {
  const ready = data?.status === "ready";
  const keyRequired = data?.status === "keyRequired";
  const location = data && "location" in data ? data.location : undefined;
  const reason = data?.status === "regionRequired" ? data.reason : location?.source === "fallback" ? location.reason : undefined;
  setWeatherText(weatherValue, ready ? `${Math.round(data.temperature)}°C` : "");
  setWeatherText(weatherStatus, ready ? (data.code === null ? "강수 상태 미상" : weatherLabels[data.code] ?? "강수 상태 미상")
    : keyRequired ? (data.reason === "invalid" ? "기상청 인증키를 확인해 주세요" : "기상청 인증키 설정 필요")
      : data?.status === "regionRequired" ? "대체 지역을 설정해 주세요" : message);
  setWeatherText(weatherLocation, location?.source === "fallback" ? "대체 지역" : location ? "Mac 현재 위치" : "");
  setWeatherText(weatherLocationNote, keyRequired ? "Mac에서 키를 등록하고 서버를 다시 실행하세요."
    : reason === "permission" ? "Mac 위치 권한 확인 필요" : reason ? "Mac 위치 확인 불가" : "");
  weatherCredit.hidden = !ready;
}

async function refreshWeather() {
  if (!connected || weatherRequest || Date.now() < nextWeatherAt) return;
  const controller = new AbortController();
  weatherRequest = controller;
  if (!nextWeatherAt) showWeather("날씨를 불러오는 중");
  try {
    const data = await request<Weather>("/api/weather", undefined, controller.signal);
    if (!controller.signal.aborted) showWeather("날씨 조회 실패", data);
  } catch {
    if (!controller.signal.aborted) showWeather("날씨 조회 실패");
  } finally {
    if (weatherRequest === controller) {
      weatherRequest = undefined;
      nextWeatherAt = Date.now() + 60_000;
    }
  }
}

function resetWeatherRequest() {
  weatherRequest?.abort();
  weatherRequest = undefined;
  nextWeatherAt = 0;
}

function showNotice(text: string, error = false) {
  notice.textContent = text;
  notice.dataset.error = String(error);
  notice.hidden = false;
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => { notice.hidden = true; }, 5500);
}

function setConnection(status: "connected" | "disconnected", label: string) {
  connected = status === "connected";
  connection.dataset.status = status;
  connectionLabel.textContent = label;
  weatherSettings.disabled = !connected;
  if (!connected) {
    resetWeatherRequest();
    showWeather(label);
  }
}

function selected(): Category | undefined {
  return deck?.categories.find(category => category.id === activeId);
}

function accept(next: Deck, preferred?: string) {
  if (deck && next.revision < deck.revision) return;
  const previous = preferred ?? activeId;
  deck = next;
  activeId = next.categories.some(category => category.id === previous) ? previous : next.categories[0]?.id;
  renderDeck();
}

function glyph(action: Action): string {
  if (action.kind === "folder") return "▰";
  if (action.kind === "system") return action.target === "lock-screen" ? "▣" : "⌗";
  return "◈";
}

function actionIcon(size: "tile-icon" | "item-icon", action?: Action) {
  const badge = el("span", "action-icon " + size);
  badge.setAttribute("aria-hidden", "true");
  badge.append(el("span", "icon-fallback", action ? glyph(action) : "+"));
  if (action) badge.dataset.kind = action.kind;
  if (connected && (action?.kind === "app" || action?.kind === "folder")) {
    const img = el("img");
    img.alt = "";
    if (size === "item-icon") img.loading = "lazy";
    img.decoding = "async";
    img.addEventListener("load", () => { badge.classList.add("has-native-icon"); }, { once: true });
    img.addEventListener("error", () => { img.remove(); }, { once: true });
    img.src = "/api/icon?" + new URLSearchParams({ kind: action.kind, target: action.target });
    badge.append(img);
  }
  return badge;
}

function tile(label: string, onClick: () => void, action?: Action) {
  const node = button("", onClick, action ? "tile" : "tile tile-add");
  node.append(actionIcon("tile-icon", action), el("span", "tile-label", label));
  return node;
}

function renderDeck() {
  const current = selected();
  addCategory.disabled = !connected;
  editDeck.disabled = !connected || !deck?.categories.length;
  deckCount.textContent = current ? "동작 " + current.entries.length + "개" : "";
  categories.hidden = !deck?.categories.length;
  categories.replaceChildren(...(deck?.categories ?? []).map(category => {
    const tab = button(category.name, () => {
      activeId = category.id;
      renderDeck();
      categories.querySelector<HTMLElement>('button[aria-pressed="true"]')?.focus();
    });
    tab.setAttribute("aria-pressed", String(category.id === activeId));
    tab.disabled = !connected;
    return tab;
  }));
  tiles.hidden = !current;
  tiles.replaceChildren();
  if (current) {
    for (const entry of current.entries) {
      const node = tile(entry.name, () => { void run(current.id, entry, node); }, entry.action);
      node.dataset.kind = entry.action.kind;
      if (entry.action.kind === "system") node.dataset.variant = entry.action.target;
      node.disabled = !connected || running;
      tiles.append(node);
    }
    if (connected) tiles.append(tile("버튼 추가", () => openPicker(current.id)));
  }
  deckNote.hidden = Boolean(current && connected);
  deckNote.textContent = connected ? "카테고리를 추가해 Mac 동작을 등록하세요." : "Mac 서버에 연결하면 버튼을 사용할 수 있습니다.";
}

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const next = await request<Deck>("/api/deck");
    const wasConnected = connected;
    setConnection("connected", "로컬 연결됨");
    if (!wasConnected || next.revision !== deck?.revision) accept(next);
    void refreshWeather();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      deck = undefined;
      setConnection("disconnected", "연결 필요");
      if (sheetKind !== "pair" && !updating) openPair();
    } else {
      setConnection("disconnected", "연결 끊김");
    }
    renderDeck();
  } finally {
    refreshing = false;
  }
}

async function run(categoryId: string, entry: Entry, source: HTMLButtonElement) {
  if (!connected || running) return;
  if (entry.action.kind === "system" && entry.action.target === "lock-screen"
    && !window.confirm("Mac의 화면을 잠글까요?")) return;
  running = true;
  for (const node of tiles.querySelectorAll("button[data-kind]")) (node as HTMLButtonElement).disabled = true;
  showNotice(entry.name + " 실행 중");
  try {
    const result = await request<{ message: string }>("/api/run", { categoryId, entryId: entry.id });
    showNotice(result.message);
  } catch (error) {
    showNotice(errorText(error), true);
    if (error instanceof ApiError && (error.status === 401 || error.status === 0)) void refresh();
  } finally {
    running = false;
    for (const node of tiles.querySelectorAll("button[data-kind]")) (node as HTMLButtonElement).disabled = !connected;
    if (source.isConnected && connected) source.focus();
  }
}

function openSheet(kind: typeof sheetKind, title: string) {
  sheetKind = kind;
  sheetTitle.textContent = title;
  sheetContent.replaceChildren();
  sheetFeedback.textContent = "";
  closeSheet.hidden = kind === "pair";
  if (!sheet.open) sheet.showModal();
}

function closeDialog() {
  sheetKind = undefined;
  sheet.close();
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "요청을 처리하지 못했습니다.";
}

async function submit(trigger: HTMLButtonElement, task: () => Promise<void>) {
  if (updating) return;
  updating = true;
  trigger.disabled = true;
  closeSheet.disabled = true;
  sheetFeedback.textContent = "";
  try {
    await task();
  } catch (error) {
    sheetFeedback.textContent = errorText(error);
    if (error instanceof ApiError && [409, 401, 0].includes(error.status)) void refresh();
  } finally {
    updating = false;
    trigger.disabled = false;
    closeSheet.disabled = false;
  }
}

function formWith(input: HTMLInputElement, label: string, action: string, process: (value: string) => Promise<void>) {
  const form = el("form");
  const actions = el("div", "sheet-actions");
  const save = button(action, undefined, "primary");
  save.type = "submit";
  actions.append(save);
  form.append(field(label, input), actions);
  form.addEventListener("submit", event => {
    event.preventDefault();
    void submit(save, () => process(input.value.trim()));
  });
  sheetContent.append(form);
  input.focus();
}

function openPair() {
  openSheet("pair", "Mac에 연결");
  sheetContent.append(el("p", "muted", "Mac에서 서버를 실행한 터미널에 표시된 8자리 코드를 입력하세요."));
  const input = el("input");
  input.inputMode = "numeric";
  input.autocomplete = "one-time-code";
  input.pattern = "[0-9]{8}";
  input.maxLength = 8;
  input.required = true;
  formWith(input, "연결 코드", "연결", async code => {
    await request("/api/pair", { code });
    closeDialog();
    await refresh();
  });
}

async function openWeatherSettings() {
  if (!connected || updating) return;
  openSheet("weather", "날씨 대체 지역");
  const current = el("p", "muted weather-region-name", "현재 설정을 불러오는 중입니다.");
  const input = el("input");
  input.type = "search";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.minLength = 2;
  input.maxLength = 80;
  input.required = true;
  const results = el("div", "items");
  results.setAttribute("aria-live", "polite");
  const remove = button("지역 삭제", () => {
    void submit(remove, () => saveRegion(null));
  }, "destructive");
  remove.hidden = true;

  async function saveRegion(region: WeatherRegion | null) {
    await request("/api/weather/region", { region });
    closeDialog();
    weatherSettings.focus();
    resetWeatherRequest();
    void refreshWeather();
    showNotice(region ? "대체 지역을 저장했습니다." : "대체 지역을 삭제했습니다.");
  }

  sheetContent.append(current, el("p", "muted", "시·군·구 또는 읍·면·동을 검색하세요. 지역명이 같으면 상위 행정구역도 입력하세요."));
  formWith(input, "지역명", "검색", async query => {
    results.replaceChildren(el("p", "muted", "지역을 검색하는 중입니다."));
    try {
      const { regions } = await request<{ regions: WeatherRegion[] }>("/api/weather/search", { query });
      results.replaceChildren(...regions.map(region => {
        const row = el("div", "item");
        const select = button("저장", () => { void submit(select, () => saveRegion(region)); });
        select.setAttribute("aria-label", region.name + " 저장");
        row.append(el("strong", "weather-region-name", region.name), select);
        return row;
      }));
      if (!regions.length) results.append(el("p", "muted", "검색 결과가 없습니다. 행정동 이름이나 상위 행정구역으로 다시 검색해 보세요."));
    } catch (error) {
      results.replaceChildren();
      throw error;
    }
  });
  const actions = el("div", "sheet-actions");
  actions.append(remove);
  sheetContent.append(results, actions);
  try {
    const { name } = await request<{ name: string | null }>("/api/weather/region");
    if (!current.isConnected) return;
    current.textContent = name ? "현재 대체 지역 · " + name : "등록한 대체 지역이 없습니다.";
    remove.hidden = !name;
  } catch (error) {
    if (current.isConnected) current.textContent = errorText(error);
  }
}

async function saveChange(revision: number, change: Change, preferred?: (next: Deck) => string | undefined) {
  const next = await request<Deck>("/api/deck", { revision, change });
  accept(next, preferred?.(next));
  closeDialog();
  showNotice("변경 내용을 저장했습니다.");
}

function openCategory() {
  if (!deck) return;
  const revision = deck.revision;
  openSheet("category", "카테고리 추가");
  const input = el("input");
  input.required = true;
  input.maxLength = maxNameLength;
  formWith(input, "카테고리 이름", "만들기", name => saveChange(revision, { type: "addCategory", name }, next => next.categories.at(-1)?.id));
}

const typeLabels: Record<ActionKind, string> = { app: "앱", folder: "폴더", system: "시스템" };

function openPicker(categoryId: string) {
  if (!deck) return;
  const revision = deck.revision;
  openSheet("picker", "동작 버튼 추가");
  const tabs = el("div", "tabs");
  const search = el("input");
  search.type = "search";
  search.placeholder = "이름으로 검색";
  search.setAttribute("aria-label", "동작 검색");
  const folderBar = el("div", "folder-bar");
  const list = el("div", "items");
  sheetContent.append(el("p", "muted", "Mac에서 실행할 동작을 선택하세요."), tabs, search, folderBar, list);
  let kind: ActionKind = "app";
  let generation = 0;
  let result: Choices = { choices: [] };

  function add(choice: Choice) {
    const node = button("추가 +", () => {
      void submit(node, () => saveChange(revision, {
        type: "addEntry", categoryId, name: choice.name.slice(0, maxNameLength), action: choice.action,
      }, () => categoryId));
    });
    node.setAttribute("aria-label", choice.name + " 버튼 추가");
    return node;
  }

  function showChoices() {
    list.replaceChildren();
    const query = search.value.trim().toLocaleLowerCase("ko");
    const matches = result.choices.filter(choice => choice.name.toLocaleLowerCase("ko").includes(query));
    for (const choice of matches) {
      const item = el("div", "item");
      const info = el("div", "item-info");
      const detail = el("div");
      detail.append(el("strong", "", choice.name), el("small", "", choice.detail));
      info.append(actionIcon("item-icon", choice.action), detail);
      const tools = el("div", "item-actions");
      if (kind === "folder") tools.append(button("탐색", () => { search.value = ""; void load(choice.action.target); }));
      tools.append(add(choice));
      item.append(info, tools);
      list.append(item);
    }
    if (!matches.length) list.append(el("p", "muted", "표시할 항목이 없습니다."));
  }

  async function load(path?: string) {
    const ticket = ++generation;
    result = { choices: [] };
    list.replaceChildren(el("p", "muted", "목록을 불러오는 중입니다."));
    folderBar.replaceChildren();
    folderBar.hidden = kind !== "folder";
    sheetFeedback.textContent = "";
    const query = new URLSearchParams({ kind });
    if (path) query.set("path", path);
    try {
      const data = await request<Choices>("/api/choices?" + query);
      if (ticket !== generation || !list.isConnected) return;
      result = data;
      if (data.current) {
        const parent = data.parent;
        if (parent) folderBar.append(button("상위", () => { search.value = ""; void load(parent); }));
        const info = el("div", "item-info");
        info.append(actionIcon("item-icon", data.current.action), el("p", "muted", data.current.detail));
        folderBar.append(info, add(data.current));
      }
      showChoices();
    } catch (error) {
      if (ticket === generation && list.isConnected) {
        list.replaceChildren(button("다시 시도", () => { void load(path); }));
        sheetFeedback.textContent = errorText(error);
      }
    }
  }

  function paintTabs() {
    tabs.replaceChildren(...(Object.keys(typeLabels) as ActionKind[]).map(type => {
      const tab = button(typeLabels[type], () => {
        kind = type;
        search.value = "";
        paintTabs();
        void load();
      });
      tab.setAttribute("aria-pressed", String(kind === type));
      return tab;
    }));
  }
  search.addEventListener("input", showChoices);
  paintTabs();
  void load();
}

function openEdit() {
  if (!deck) return;
  const revision = deck.revision;
  const editingId = activeId;
  const draft = structuredClone(deck.categories);
  openSheet("edit", "컨트롤 덱 편집");
  const tabs = el("div", "tabs");
  const description = el("p", "muted");
  const list = el("div", "items");
  const actions = el("div", "sheet-actions");
  const save = button("완료", () => {
    void submit(save, () => saveChange(revision, {
      type: "edit", order: draft.map(category => ({ id: category.id, entries: category.entries.map(entry => entry.id) })),
    }));
  }, "primary");
  actions.append(button("취소", () => { if (!updating) closeDialog(); }), save);
  sheetContent.append(tabs, description, list, actions);
  let mode: "entries" | "categories" = "entries";

  function draw() {
    tabs.replaceChildren(...(["entries", "categories"] as const).map(key => {
      const node = button(key === "entries" ? "동작 버튼" : "카테고리", () => { mode = key; draw(); });
      node.setAttribute("aria-pressed", String(key === mode));
      return node;
    }));
    const category = draft.find(item => item.id === editingId);
    const items: { name: string }[] = mode === "categories" ? draft : category?.entries ?? [];
    description.textContent = mode === "categories" ? "카테고리 순서를 변경하거나 삭제하세요."
      : category ? category.name + "의 동작 버튼을 편집하세요." : "편집할 카테고리가 없습니다.";
    list.replaceChildren();
    items.forEach((item, index) => {
      const row = el("div", "item");
      row.append(el("strong", "", item.name));
      const tools = el("div", "item-actions");
      for (const step of [-1, 1]) {
        const move = button(step < 0 ? "↑" : "↓", () => {
          if (updating) return;
          const target = index + step;
          [items[index], items[target]] = [items[target], items[index]];
          draw();
        });
        move.disabled = index + step < 0 || index + step >= items.length;
        move.setAttribute("aria-label", item.name + (step < 0 ? " 위로 이동" : " 아래로 이동"));
        tools.append(move);
      }
      const remove = button("삭제", () => {
        if (updating) return;
        const prompt = mode === "categories" ? item.name + " 카테고리와 그 안의 버튼을 삭제할까요?" : item.name + " 버튼을 삭제할까요?";
        if (!window.confirm(prompt)) return;
        items.splice(index, 1);
        draw();
      }, "destructive");
      remove.setAttribute("aria-label", item.name + " 삭제");
      tools.append(remove);
      row.append(tools);
      list.append(row);
    });
    if (!items.length) list.append(el("p", "muted", "편집할 항목이 없습니다."));
  }
  draw();
}

connection.addEventListener("click", () => { void refresh(); });
weatherSettings.addEventListener("click", () => { void openWeatherSettings(); });
addCategory.addEventListener("click", openCategory);
editDeck.addEventListener("click", openEdit);
closeSheet.addEventListener("click", closeDialog);
sheet.addEventListener("cancel", event => {
  event.preventDefault();
  if (sheetKind !== "pair" && !updating) closeDialog();
});
window.addEventListener("focus", () => { void refresh(); });
window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 12_000);
document.addEventListener("visibilitychange", updateClock);
window.setInterval(updateClock, 1000);
updateClock();
void refresh();
