import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { SETTINGS_SECTION_NAMES } from "@boros/shared";
import YAML from "yaml";

/**
 * The brain defaults, assembled from one file per settings section (ADR 0080): `brain/defaults.d/<section>.yaml`
 * holds the value of section `<section>` of SettingsSchema (`packages/shared/src/settings/<section>.ts`). Cards that
 * add different sections then write different files.
 */

/** The folder of section files next to a defaults file: `brain/defaults.yaml` → `brain/defaults.d`. */
export function sectionsDirOf(defaultsFile: string): string {
  return join(dirname(defaultsFile), "defaults.d");
}

/**
 * The defaults assembled from a folder of section files, in the order of SettingsSchema's registry. A file whose name
 * is no section of the schema is refused: zod would drop its values without a word.
 */
export function assembleDefaults(dir: string): Record<string, unknown> {
  const known = new Set<string>(SETTINGS_SECTION_NAMES);
  const found = new Map<string, unknown>();
  for (const file of readdirSync(dir).sort()) {
    const ext = extname(file);
    if (ext !== ".yaml" && ext !== ".yml") continue;
    const section = file.slice(0, -ext.length);
    const where = join(dir, file);
    if (!known.has(section))
      throw new Error(`${where}: "${section}" is not a settings section (packages/shared/src/settings.ts)`);
    if (found.has(section)) throw new Error(`${where}: section "${section}" is defined by two files`);
    let value: unknown;
    try {
      value = YAML.parse(readFileSync(where, "utf8"));
    } catch (e) {
      throw new Error(`${where}: ${e instanceof Error ? e.message : String(e)}`);
    }
    found.set(section, value);
  }
  const out: Record<string, unknown> = {};
  for (const section of SETTINGS_SECTION_NAMES) if (found.has(section)) out[section] = found.get(section);
  return out;
}

/**
 * The raw defaults for a defaults file: assembled from the `defaults.d` folder beside it when there is one (boros's
 * brain), else the file itself (a test's own defaults file).
 */
export function readDefaults(defaultsFile: string): unknown {
  const dir = sectionsDirOf(defaultsFile);
  if (existsSync(dir) && statSync(dir).isDirectory()) return assembleDefaults(dir);
  return YAML.parse(readFileSync(defaultsFile, "utf8"));
}
