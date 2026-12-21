import { readFileSync } from "node:fs"; // expect: lint/style/noRestrictedImports
import { parse } from "yaml"; // expect: lint/style/noRestrictedImports
import { store } from "@boros/store-sqlite"; // expect: lint/style/noRestrictedImports
import { core } from "zod/v4/core"; // expect: lint/style/noRestrictedImports
import { outside } from "../../../outside.ts"; // expect: lint/style/noRestrictedImports

export const used = [readFileSync, parse, store, core, outside];
