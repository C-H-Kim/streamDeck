export const systemActions = {
  "capture-screen": "전체 캡처",
  "capture-area": "영역 캡처",
  "lock-screen": "화면 잠금",
} as const;

export type SystemAction = keyof typeof systemActions;
export type ActionKind = "app" | "folder" | "system";
export type Action = { kind: ActionKind; target: string };

export interface Entry {
  id: string;
  name: string;
  action: Action;
}

export interface Category {
  id: string;
  name: string;
  entries: Entry[];
}

export interface Deck {
  version: 1;
  revision: number;
  categories: Category[];
}

export interface Choice {
  name: string;
  detail: string;
  action: Action;
}

export interface Choices {
  path?: string;
  parent?: string;
  current?: Choice;
  choices: Choice[];
}

export type Change =
  | { type: "addCategory"; name: string }
  | { type: "addEntry"; categoryId: string; name: string; action: Action }
  | { type: "edit"; order: { id: string; entries: string[] }[] };

export const maxCategories = 30;
export const maxEntries = 60;
export const maxNameLength = 40;

export function isSystemAction(target: string): target is SystemAction {
  return Object.hasOwn(systemActions, target);
}
