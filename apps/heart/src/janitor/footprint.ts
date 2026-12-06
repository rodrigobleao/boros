import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

/** What boros keeps on disk, by kind (principle 9). */
export const CATEGORIES = ["worktrees", "stores", "temp", "transcripts", "logs"] as const;
export type Category = (typeof CATEGORIES)[number];

/** boros's disk footprint: bytes per category and in total, as measured at `at`. */
export interface Footprint {
  bytes: Record<Category, number>;
  total: number;
  at: string;
}

/** Folders read at once while measuring: enough to be quick, few enough never to run out of file descriptors. */
const PARALLEL = 32;

function code(e: unknown): unknown {
  return typeof e === "object" && e !== null && "code" in e ? e.code : undefined;
}

/**
 * Bytes `path` takes on disk (allocated blocks, like `du`), following no link. A file linked from several places
 * (pnpm's hard links from a store into node_modules) counts once per `seen` set. A path that vanishes while being
 * measured counts as nothing.
 */
export async function diskUsage(path: string, seen: Set<string> = new Set()): Promise<number> {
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
  const walk = async (p: string): Promise<number> => {
    await slot();
    let size = 0;
    let children: string[] = [];
    try {
      const s = await lstat(p);
      const key = `${s.dev}:${s.ino}`;
      if (s.nlink > 1 && !s.isDirectory()) {
        if (seen.has(key)) return 0;
        seen.add(key);
      }
      size = s.blocks > 0 ? s.blocks * 512 : s.size;
      if (s.isDirectory()) children = (await readdir(p)).map((n) => join(p, n));
    } catch (e) {
      // Removed while measuring (a session ended), or unreadable: it takes no space boros could free.
      if (code(e) !== "ENOENT" && code(e) !== "EACCES" && code(e) !== "EPERM") throw e;
    } finally {
      release();
    }
    const sizes = await Promise.all(children.map(walk));
    return sizes.reduce((a, b) => a + b, size);
  };
  return walk(path);
}

/** Measures every category's folders; a missing folder takes nothing. */
export async function measure(dirs: Record<Category, string[]>, at: Date): Promise<Footprint> {
  const seen = new Set<string>();
  const bytes = Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Record<Category, number>;
  for (const c of CATEGORIES) for (const d of dirs[c]) bytes[c] += await diskUsage(d, seen);
  return { bytes, total: CATEGORIES.reduce((sum, c) => sum + bytes[c], 0), at: at.toISOString() };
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
  return `Disk: boros uses ${formatBytes(f.total)} of its ${budgetGb} GB budget (${parts}); ${free}.`;
}
