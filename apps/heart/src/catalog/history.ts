import { execa } from "execa";
import YAML from "yaml";
import type { CatalogItem } from "./catalog";

async function git(cwd: string, ...args: string[]): Promise<string | null> {
  const r = await execa("git", args, { cwd, reject: false, stripFinalNewline: false });
  return r.exitCode === 0 ? r.stdout : null;
}

function versionOf(itemYaml: string): unknown {
  try {
    return (YAML.parse(itemYaml) as { version?: unknown } | null)?.version;
  } catch {
    return undefined; // a commit with a broken item.yaml publishes no version
  }
}

/**
 * Whether `content` is what the catalog shipped as `file` of `item` at `version`: the current payload when that is
 * the current version, otherwise any commit of the catalog in which the item declared that version. A catalog
 * without that history can confirm nothing, so the answer is no.
 */
export async function shippedAt(
  item: CatalogItem,
  version: string,
  file: string,
  content: string,
  current: string,
): Promise<boolean> {
  if (version === item.version && content === current) return true;
  const log = await git(item.dir, "log", "--format=%H", "--", ".");
  for (const sha of log?.split("\n").filter(Boolean) ?? []) {
    const meta = await git(item.dir, "show", `${sha}:./item.yaml`);
    if (meta === null || versionOf(meta) !== version) continue;
    if ((await git(item.dir, "show", `${sha}:./files/${file}`)) === content) return true;
  }
  return false;
}
