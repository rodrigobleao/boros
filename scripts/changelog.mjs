#!/usr/bin/env node
// Brain changelog fragments (HEART-106). Each card adds its entries as one file under brain/changelog.d/ instead of
// editing brain/CHANGELOG.md, so cards never conflict on it. A release assembles them into a version section.
//
//   node scripts/changelog.mjs check                 validate every fragment
//   node scripts/changelog.mjs preview               print the unreleased section the fragments make
//   node scripts/changelog.mjs release 1.1.0 [date]  write it to brain/CHANGELOG.md and remove the fragments
//
// A fragment is Markdown with Keep a Changelog headings and bullets (continuation lines indented by two spaces):
//
//   ### Changed
//   - Fang protocol: … (HEART-106).
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Sections in the order a version lists them. */
export const SECTIONS = ["Added", "Changed", "Deprecated", "Removed", "Renamed", "Fixed", "Security"];

const VERSION = /^\d+\.\d+\.\d+$/;

/**
 * The entries of one fragment by section.
 * @param {string} text
 * @param {string} name the fragment's file name, for errors
 * @returns {Map<string, string[]>}
 */
export function parseFragment(text, name) {
  /** @type {Map<string, string[]>} */
  const sections = new Map();
  /** @type {string[] | null} */
  let entries = null;
  for (const [i, line] of text.split("\n").entries()) {
    const where = `${name}:${i + 1}`;
    if (line.trim() === "") continue;
    const heading = /^### (.+)$/.exec(line);
    if (heading) {
      const section = heading[1]?.trim() ?? "";
      if (!SECTIONS.includes(section)) {
        throw new Error(`${where}: unknown section "${section}" (expected one of ${SECTIONS.join(", ")})`);
      }
      entries = sections.get(section) ?? [];
      sections.set(section, entries);
    } else if (line.startsWith("- ")) {
      if (!entries) throw new Error(`${where}: an entry before any "### Section" heading`);
      entries.push(line);
    } else if (line.startsWith("  ") && entries && entries.length > 0) {
      entries[entries.length - 1] += `\n${line}`;
    } else {
      throw new Error(
        `${where}: expected "### Section", "- entry" or a continuation line indented by two spaces`,
      );
    }
  }
  if ([...sections.values()].every((e) => e.length === 0)) throw new Error(`${name}: no entries`);
  return sections;
}

/**
 * Every fragment's entries, merged by section, fragments in file name order.
 * @param {Array<{ name: string, text: string }>} fragments
 * @returns {string} the sections, or "" when there is nothing
 */
export function unreleased(fragments) {
  /** @type {Map<string, string[]>} */
  const merged = new Map();
  for (const f of [...fragments].sort((a, b) => a.name.localeCompare(b.name))) {
    for (const [section, entries] of parseFragment(f.text, f.name)) {
      merged.set(section, [...(merged.get(section) ?? []), ...entries]);
    }
  }
  return SECTIONS.filter((s) => (merged.get(s) ?? []).length > 0)
    .map((s) => `### ${s}\n${(merged.get(s) ?? []).join("\n")}`)
    .join("\n\n");
}

/**
 * The changelog with a new version section, newest first, right above the previous one.
 * @param {string} changelog
 * @param {Array<{ name: string, text: string }>} fragments
 * @param {string} version
 * @param {string} date YYYY-MM-DD
 * @returns {string}
 */
export function release(changelog, fragments, version, date) {
  if (!VERSION.test(version)) throw new Error(`"${version}" is not a version (x.y.z)`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`"${date}" is not a date (YYYY-MM-DD)`);
  if (changelog.includes(`## [${version}]`)) throw new Error(`${version} is already in the changelog`);
  const body = unreleased(fragments);
  if (!body) throw new Error("no fragments to release");
  const section = `## [${version}] - ${date}\n\n${body}\n\n`;
  const at = changelog.search(/^## \[/m);
  return at < 0
    ? `${changelog.trimEnd()}\n\n${section}`
    : changelog.slice(0, at) + section + changelog.slice(at);
}

/**
 * The fragment files in a folder (README.md excluded).
 * @param {string} dir
 * @returns {Array<{ name: string, text: string }>}
 */
export function readFragments(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith(".md") && n !== "README.md")
    .map((name) => ({ name, text: readFileSync(join(dir, name), "utf8") }));
}

/**
 * @param {string[]} args
 * @param {string} brain the brain folder
 * @returns {string} what to print
 */
export function main(args, brain) {
  const dir = join(brain, "changelog.d");
  const file = join(brain, "CHANGELOG.md");
  const fragments = readFragments(dir);
  const [command, version, date = new Date().toISOString().slice(0, 10)] = args;
  if (command === "check") {
    for (const f of fragments) parseFragment(f.text, f.name);
    return `${fragments.length} changelog fragments are valid`;
  }
  if (command === "preview") return unreleased(fragments) || "(no fragments)";
  if (command === "release") {
    writeFileSync(file, release(readFileSync(file, "utf8"), fragments, version ?? "", date));
    for (const f of fragments) rmSync(join(dir, f.name));
    return `brain/CHANGELOG.md: ${version} with ${fragments.length} fragments`;
  }
  throw new Error("usage: changelog.mjs check | preview | release <x.y.z> [YYYY-MM-DD]");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(main(process.argv.slice(2), join(import.meta.dirname, "..", "brain")));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
