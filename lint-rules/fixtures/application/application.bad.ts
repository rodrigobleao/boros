import { readFileSync } from "node:fs"; // expect: lint/style/noRestrictedImports
import { store } from "@boros/store-sqlite"; // expect: lint/style/noRestrictedImports

export function stamp(): number {
  return Date.now(); // expect: lint/style/noRestrictedGlobals
}

export const used = [readFileSync, store];
