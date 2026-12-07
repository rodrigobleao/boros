import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { loadPrey } from "./prey";

/** One file of an item as the prey shipped it. */
export interface Shipped {
  name: string;
  version: string;
  /** Where the file lands in a repository. */
  path: string;
}

/**
 * Every file the prey ever shipped, found by its content: adopted files carry no metadata, so a project file is
 * recognised only when it is byte-identical to one of these.
 */
export interface PreyHistory {
  /** What was shipped with exactly this content. Empty files identify nothing. */
  of(content: Buffer): Shipped[];
  /** Every path a payload file ever had. */
  paths: ReadonlySet<string>;
}

type ObjectFormat = "sha1" | "sha256";

/** The id git gives a file with this content. */
function blobId(content: Buffer, format: ObjectFormat): string {
  return createHash(format).update(`blob ${content.length}\0`).update(content).digest("hex");
}

const EMPTY = new Set([blobId(Buffer.alloc(0), "sha1"), blobId(Buffer.alloc(0), "sha256")]);

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** The prey's last commit, or null when it has no history. */
function headOf(root: string): string | null {
  try {
    return git(root, "rev-parse", "--verify", "HEAD").trim();
  } catch {
    return null; // not a git repository, or one without commits: only the current files are known
  }
}

function versionOf(itemYaml: string): string | null {
  try {
    const version = (YAML.parse(itemYaml) as { version?: unknown } | null)?.version;
    return typeof version === "string" ? version : null;
  } catch {
    return null; // a commit with a broken item.yaml publishes no version
  }
}

type Entry = Shipped & { blob: string };

const ITEM_PATH = /^(?:skills|guidelines|processes|recipes)\/([^/]+)\/(?:(item\.yaml)|files\/(.+))$/;

/** What each commit of the prey shipped: for every item, its files with the version item.yaml declared then. */
function committed(root: string): Entry[] {
  const entries = new Map<string, Entry>();
  const versions = new Map<string, string | null>();
  for (const commit of git(root, "rev-list", "HEAD", "--", ".").split("\n").filter(Boolean)) {
    const declared = new Map<string, string>();
    const files: Array<{ name: string; path: string; blob: string }> = [];
    // Run inside the prey, ls-tree lists only its files, relative to it, even in a larger repository.
    for (const line of git(root, "ls-tree", "-r", "-z", commit).split("\0")) {
      const [meta, file] = line.split("\t");
      const match = ITEM_PATH.exec(file ?? "");
      const blob = meta?.split(" ")[2];
      if (!match || !blob) continue;
      const [, name = "", itemYaml, path] = match;
      if (itemYaml) {
        if (!versions.has(blob)) versions.set(blob, versionOf(git(root, "cat-file", "blob", blob)));
        const version = versions.get(blob);
        if (version) declared.set(name, version);
      } else if (path) files.push({ name, path, blob });
    }
    for (const f of files) {
      const version = declared.get(f.name);
      if (version) entries.set(`${f.name}\0${version}\0${f.path}\0${f.blob}`, { ...f, version });
    }
  }
  return [...entries.values()];
}

/** Reading the history costs one git call per commit, so it is kept until the prey gets a new one. */
const cache = new Map<string, { head: string; entries: Entry[] }>();

/** The files of the prey now, plus those of every commit of it. Without history, only the current ones. */
export function preyHistory(root: string): PreyHistory {
  const head = headOf(root);
  const format: ObjectFormat = head?.length === 64 ? "sha256" : "sha1";
  let past: Entry[] = [];
  if (head) {
    const known = cache.get(root);
    past = known?.head === head ? known.entries : committed(root);
    cache.set(root, { head, entries: past });
  }
  const current = loadPrey(root).items.flatMap((item) =>
    item.files.map((path) => ({
      name: item.name,
      version: item.version,
      path,
      blob: blobId(readFileSync(join(item.dir, "files", path)), format),
    })),
  );
  const byBlob = new Map<string, Shipped[]>();
  const paths = new Set<string>();
  for (const { blob, ...shipped } of [...past, ...current]) {
    paths.add(shipped.path);
    if (EMPTY.has(blob)) continue;
    byBlob.set(blob, [...(byBlob.get(blob) ?? []), shipped]);
  }
  return { paths, of: (content) => byBlob.get(blobId(content, format)) ?? [] };
}
