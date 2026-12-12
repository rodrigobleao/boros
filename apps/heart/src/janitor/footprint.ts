import type { BigIntStats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join, sep } from "node:path";

/** What boros keeps on disk, by kind (principle 9). */
export const CATEGORIES = ["worktrees", "stores", "temp", "transcripts", "logs"] as const;
export type Category = (typeof CATEGORIES)[number];

/** boros's disk footprint: bytes per category and in total, as measured at `at`. */
export interface Footprint {
  bytes: Record<Category, number>;
  total: number;
  at: string;
  /**
   * Bytes of the analysis archive (HEART-162): shown, never deleted, so outside `total` and the budget. Absent when
   * not measured.
   */
  archive?: number;
}

/** Folders read at once while measuring: enough to be quick, few enough never to run out of file descriptors. */
const PARALLEL = 32;

function code(e: unknown): unknown {
  return typeof e === "object" && e !== null && "code" in e ? e.code : undefined;
}

/** 2000-01-01: no store writes a file dated earlier, but package archives date every file they hold so. */
const ARCHIVE_DATES_NS = 946_684_800_000_000_000n;

/**
 * What a file shares with its APFS clone: its volume, size and modification time, which cloning keeps while giving
 * the clone an inode of its own and full-size `blocks`. Null when that proves nothing: an empty file, or a date an
 * archive fixed.
 */
function cloneKey(s: BigIntStats): string | null {
  if (!s.isFile() || s.size === 0n || s.mtimeNs < ARCHIVE_DATES_NS) return null;
  return `clone:${s.dev}:${s.size}:${s.mtimeNs}`;
}

/**
 * Bytes `path` takes on disk (allocated blocks, like `du`), following no link. A file linked from several places
 * (pnpm's hard links from a store into node_modules) counts once per `seen` set. Clones of store files (what pnpm
 * makes on APFS) count only in the store: measuring with `store` remembers its files in `seen`, and a later file in a
 * `node_modules` folder with the same size and modification time counts as nothing. A path that vanishes while being
 * measured counts as nothing.
 */
export async function diskUsage(
  path: string,
  seen: Set<string> = new Set(),
  { store = false }: { store?: boolean } = {},
): Promise<number> {
  let active = 0;
  const waiting: Array<() => void> = [];
  const slot = async () => {
    if (active >= PARALLEL) await new Promise<void>((r) => waiting.push(r));
    active++;
  };
  const release = () => {
    active--;
    waiting.shift()?.();
  };
  const walk = async (p: string, inModules: boolean): Promise<number> => {
    await slot();
    let size = 0;
    let children: string[] = [];
    try {
      const s = await lstat(p, { bigint: true });
      const key = `${s.dev}:${s.ino}`;
      if (s.nlink > 1n && !s.isDirectory()) {
        if (seen.has(key)) return 0;
        seen.add(key);
      }
      const clone = store || inModules ? cloneKey(s) : null;
      // A store's files are the originals and count in full; two installs that merely look alike both count too.
      if (clone !== null && store) seen.add(clone);
      else if (clone !== null && seen.has(clone)) return 0;
      size = Number(s.blocks > 0n ? s.blocks * 512n : s.size);
      if (s.isDirectory()) children = await readdir(p);
    } catch (e) {
      // Removed while measuring (a session ended), or unreadable: it takes no space boros could free.
      if (code(e) !== "ENOENT" && code(e) !== "EACCES" && code(e) !== "EPERM") throw e;
    } finally {
      release();
    }
    const sizes = await Promise.all(children.map((n) => walk(join(p, n), inModules || n === "node_modules")));
    return sizes.reduce((a, b) => a + b, size);
  };
  return walk(path, path.split(sep).includes("node_modules"));
}

/**
 * Measures every category's folders, and the archive's when given (outside the total); a missing folder takes
 * nothing.
 */
export async function measure(
  dirs: Record<Category, string[]>,
  at: Date,
  archive?: string,
): Promise<Footprint> {
  const seen = new Set<string>();
  const bytes = Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Record<Category, number>;
  // Stores go first: what is cloned or linked from them then adds nothing where it was installed.
  for (const c of ["stores", ...CATEGORIES.filter((c) => c !== "stores")] as const)
    for (const d of dirs[c]) bytes[c] += await diskUsage(d, seen, { store: c === "stores" });
  const total = CATEGORIES.reduce((sum, c) => sum + bytes[c], 0);
  if (archive === undefined) return { bytes, total, at: at.toISOString() };
  return { bytes, total, at: at.toISOString(), archive: await diskUsage(archive, seen) };
}

const GB = 1024 ** 3;
const MB = 1024 ** 2;

/** Bytes for people: GB with one decimal from 1 GB, MB below. */
export function formatBytes(n: number): string {
  return n >= GB ? `${(n / GB).toFixed(1)} GB` : `${Math.round(n / MB)} MB`;
}

/**
 * One line for the status and the digest: boros's footprint against its budget, by category, and the machine's
 * free space.
 */
export function footprintLine(f: Footprint | null, budgetGb: number, freeGb: number | null): string {
  const free = freeGb === null ? "free space unknown" : `${freeGb.toFixed(1)} GB free on the machine`;
  if (!f) return `Disk: boros's footprint is not measured yet; ${free}.`;
  const parts = CATEGORIES.map((c) => `${c} ${formatBytes(f.bytes[c])}`).join(", ");
  // The archive closes the list, inside the brackets: it is never deleted, so it is outside the total and the budget.
  const archive =
    f.archive === undefined ? "" : `; archive ${formatBytes(f.archive)} kept outside the budget`;
  return `Disk: boros uses ${formatBytes(f.total)} of its ${budgetGb} GB budget (${parts}${archive}); ${free}.`;
}
