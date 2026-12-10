#!/usr/bin/env node
// ADR numbers are unique (HEART-113). Each decision record in docs/adr/ is `NNNN-what.md`; two cards that ran at once
// may take the same number, and the heart renumbers the later one when it merges. This check pins the result: it
// fails when two files of the folder share a number.
//
//   node scripts/adr-numbers.mjs check [dir]   fail when two ADRs in dir (default docs/adr) share a number
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const NUMBERED = /^(\d{4,})-.+\.md$/;

/**
 * The numbers more than one file name takes, each with its files, in number order.
 * @param {string[]} names file names of the ADR folder
 * @returns {Array<{ number: string, files: string[] }>}
 */
export function duplicateNumbers(names) {
  /** @type {Map<string, string[]>} */
  const byNumber = new Map();
  for (const name of [...names].sort()) {
    const m = NUMBERED.exec(name);
    if (!m) continue;
    const number = m[1] ?? "";
    byNumber.set(number, [...(byNumber.get(number) ?? []), name]);
  }
  return [...byNumber]
    .filter(([, files]) => files.length > 1)
    .map(([number, files]) => ({ number, files }))
    .sort((a, b) => Number(a.number) - Number(b.number));
}

/**
 * Run a command; throws with every duplicate when the check fails.
 * @param {string[]} args
 * @param {string} root the repository root
 */
export function main(args, root = process.cwd()) {
  const [command, dir = "docs/adr"] = args;
  if (command !== "check") throw new Error("usage: node scripts/adr-numbers.mjs check [dir]");
  const folder = join(root, dir);
  if (!existsSync(folder)) return;
  const twice = duplicateNumbers(readdirSync(folder));
  if (twice.length > 0) {
    throw new Error(
      `ADR numbers taken twice in ${dir}:\n${twice.map((d) => `  ${d.number}: ${d.files.join(", ")}`).join("\n")}`,
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
