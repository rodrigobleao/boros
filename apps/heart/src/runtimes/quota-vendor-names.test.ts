import { type Dirent, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../../../..");
const SOURCE = [
  "apps/heart/src",
  "apps/heart/bin",
  "apps/heart/test",
  "apps/ui/src",
  "apps/supervisor/src",
  "apps/watchdog/src",
  "packages",
];
const CLAUDE_ADAPTER = "apps/heart/src/runtimes/claude.ts";
/** This file: it names the method only in pieces. */
const SELF = relative(ROOT, import.meta.filename);
/** Built in pieces, so this test never matches itself. */
const USAGE_METHOD = ["usage", "EXPERIMENTAL", "MAY", "CHANGE"].join("_");

function sources(dir: string): string[] {
  let entries: Dirent[] = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return []; // a folder this checkout does not have
  }
  return entries.flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" || e.name === "dist" ? [] : sources(path);
    return /\.(ts|tsx|mts|js|mjs)$/.test(e.name) ? [path] : [];
  });
}

describe("vendor names of quota readers (boros#1300)", () => {
  it("names the Claude SDK usage method only inside the Claude adapter", () => {
    const naming = SOURCE.flatMap((dir) => sources(join(ROOT, dir)))
      .map((path) => relative(ROOT, path))
      .filter((path) => path !== SELF && readFileSync(join(ROOT, path), "utf8").includes(USAGE_METHOD));
    expect(naming).toEqual([CLAUDE_ADAPTER]);
  });
});
