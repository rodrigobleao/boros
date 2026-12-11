import { execFileSync } from "node:child_process";
import type { ProcessInfo, ProcessTree } from "./types";

/** One row of `ps`: the process, its parent, when it started and the CPU it used itself. */
export interface PsRow {
  pid: number;
  ppid: number;
  /** Epoch ms, from `lstart` (one-second resolution). */
  startedAt: number;
  /** CPU time of the process itself, ms. */
  cpuMs: number;
}

/**
 * A CPU time as `ps -o time` prints it: `[DD-][HH:]MM:SS[.ss]` (Linux and macOS differ only in which parts they
 * show). Null when the text is not one.
 */
export function parseCpuTime(text: string): number | null {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:[.,]\d+)?)$/.exec(text.trim());
  if (!m) return null;
  const [, days, hours, minutes, seconds] = m;
  const s =
    Number(days ?? 0) * 86_400 +
    Number(hours ?? 0) * 3_600 +
    Number(minutes) * 60 +
    Number((seconds ?? "0").replace(",", "."));
  return Number.isFinite(s) ? Math.round(s * 1000) : null;
}

/**
 * The rows of `ps -axo pid=,ppid=,lstart=,time=` run with LC_ALL=C: `lstart` is five words
 * (`Thu Dec 10 22:44:10 2026`). Lines that do not parse are left out: ps output is external input.
 */
export function parsePs(output: string): PsRow[] {
  const rows: PsRow[] = [];
  for (const line of output.split("\n")) {
    const words = line.trim().split(/\s+/);
    if (words.length < 8) continue;
    const [pidText, ppidText, ...rest] = words;
    const pid = Number(pidText);
    const ppid = Number(ppidText);
    const startedAt = Date.parse(rest.slice(0, 5).join(" "));
    const cpuMs = parseCpuTime(rest[5] ?? "");
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || !Number.isFinite(startedAt) || cpuMs === null)
      continue;
    rows.push({ pid, ppid, startedAt, cpuMs });
  }
  return rows;
}

/**
 * The machine's process table read with `ps` (HEART-122). A process's CPU is its whole tree's: a test runner's
 * workers count for the command that started them. One snapshot serves every read within `cacheMs`, except for a
 * pid it does not list: that process may have started since, so ps is run again before it counts as gone.
 */
export class PsProcessTable implements ProcessTree {
  private snapshot: { at: number; rows: Map<number, PsRow>; children: Map<number, PsRow[]> } | null = null;

  constructor(
    private readonly opts: {
      /** Runs ps; injected in tests. */
      ps?: () => string;
      /** Sends a signal; injected in tests. */
      signal?: (pid: number) => void;
      cacheMs?: number;
      now?: () => number;
    } = {},
  ) {}

  read(pid: number): ProcessInfo | null {
    const cached = this.snapshot;
    let s = this.table();
    if (s === cached && !s.rows.has(pid)) {
      this.snapshot = null;
      s = this.table();
    }
    const row = s.rows.get(pid);
    if (!row) return null;
    let cpuMs = 0;
    for (const p of this.tree(pid)) cpuMs += p.cpuMs;
    return { pid, startedAt: row.startedAt, cpuMs };
  }

  children(pid: number): ProcessInfo[] {
    return (this.table().children.get(pid) ?? [])
      .map((c) => this.read(c.pid))
      .filter((p): p is ProcessInfo => p !== null)
      .sort((a, b) => a.startedAt - b.startedAt || a.pid - b.pid);
  }

  kill(pid: number): void {
    // The tree is read fresh: a process started since the last snapshot dies too.
    this.snapshot = null;
    const tree = this.tree(pid);
    // Children first, so none is re-parented and missed while its parent dies.
    for (const p of tree.reverse()) this.signal(p.pid);
    this.snapshot = null;
  }

  private signal(pid: number): void {
    try {
      if (this.opts.signal) this.opts.signal(pid);
      else process.kill(pid, "SIGKILL");
    } catch (e) {
      // Gone already: nothing to kill.
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
    }
  }

  /** The process and every process under it, parents before children. */
  private tree(pid: number): PsRow[] {
    const s = this.table();
    const root = s.rows.get(pid);
    if (!root) return [];
    const out: PsRow[] = [root];
    const seen = new Set<number>([pid]);
    for (let i = 0; i < out.length; i++)
      for (const c of s.children.get(out[i]?.pid ?? -1) ?? [])
        if (!seen.has(c.pid)) {
          seen.add(c.pid);
          out.push(c);
        }
    return out;
  }

  private table(): { rows: Map<number, PsRow>; children: Map<number, PsRow[]> } {
    const now = (this.opts.now ?? Date.now)();
    const cached = this.snapshot;
    if (cached && now - cached.at < (this.opts.cacheMs ?? 1000)) return cached;
    const rows = new Map<number, PsRow>();
    const children = new Map<number, PsRow[]>();
    for (const r of parsePs(this.runPs())) {
      rows.set(r.pid, r);
      const list = children.get(r.ppid) ?? [];
      list.push(r);
      children.set(r.ppid, list);
    }
    this.snapshot = { at: now, rows, children };
    return this.snapshot;
  }

  private runPs(): string {
    if (this.opts.ps) return this.opts.ps();
    return execFileSync("ps", ["-axo", "pid=,ppid=,lstart=,time="], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
      timeout: 10_000,
      maxBuffer: 16 * 1024 * 1024,
    });
  }
}
