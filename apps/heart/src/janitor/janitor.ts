import {
  copyFileSync,
  existsSync,
  lstatSync,
  readdirSync,
  realpathSync,
  rmSync,
  truncateSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { CardStatus } from "@boros/shared";
import { archiveIn } from "../archive/archive";
import { cwdFolderName } from "../pipeline/runner";
import { cardIdOfFolder, worktreeKey } from "../provisioning/worktrees";
import { type Category, diskUsage, type Footprint, formatBytes, measure } from "./footprint";

/** The folders boros owns, by what they hold. */
export interface JanitorDirs {
  /** ~/.boros: nothing outside it (and the agent temp roots) is ever touched. */
  home: string;
  worktrees: string;
  stores: string;
  /** Sessions' own temporary folders, one per session id (~/.boros/tmp). */
  sessionTemp: string;
  transcripts: string;
  logs: string;
  /**
   * The heart's own output (heart.log, heart.err.log), which launchd writes outside the state folder
   * (~/Library/Logs/boros): rotated, counted and trimmed like the logs folder.
   */
  heartLogs?: string;
  /** Where agent runtimes keep their temporary folders (/tmp/claude-<uid>). */
  agentTemp: string[];
  /**
   * The analysis archive (HEART-162), default `archive` in the state folder: measured, never deleted, whatever the
   * budget.
   */
  archive?: string;
  /**
   * Temporary folders boros shares with everything else (default: this process's own): only old boros test folders
   * are removed from them.
   */
  sharedTemp?: string[];
}

export interface JanitorDeps {
  dirs: JanitorDirs;
  /** Sessions running in this process: their temporary folders and transcripts are in use. */
  liveSessions: () => ReadonlySet<string>;
  /** Cards running now, as `<project>/<card>`. */
  runningCards: () => ReadonlySet<string>;
  /** Cards with a stored checkpoint, as `<project>/<card>`: their worktree is kept for their resume (HEART-22). */
  checkpointed?: () => ReadonlySet<string>;
  /** A card's last known status, or null when boros does not know the card. */
  cardStatus: (project: string, card: string) => CardStatus | null;
  /** Removes a done or cancelled card's worktree (keeping a cancelled card's work on its branch first). */
  removeWorktree: (project: string, card: string, path: string) => Promise<void>;
  /** Deletes transcripts past the retention (SessionManager.pruneTranscripts); returns the files removed. */
  pruneTranscripts: () => string[];
  settings: () => { budgetGb: number; logMaxMb: number };
  /** One notification for a sweep that deleted items to get under the budget. */
  notify: (title: string, body: string) => void;
  warn?: (message: string) => void;
  now: () => Date;
}

/** Something the janitor removed, and why. */
export interface Removal {
  category: Category;
  path: string;
  why: string;
}

export interface SweepReport {
  /** Leftovers removed by the hourly rules. */
  removed: Removal[];
  /** Leftovers removed to get under the budget, oldest first. */
  overBudget: Removal[];
  /** Logs rotated because they were over the size cap. */
  rotated: string[];
  /** The footprint after the sweep. */
  footprint: Footprint;
}

/** What `mktemp` names a folder or file: `<prefix>.<random>` (`tmp.Xa81kd`, `check.AbC123`). */
const MKTEMP = /^[\w-]*\.[A-Za-z0-9]{6,}$/;
/** An agent's mktemp leftover older than this is abandoned; under the budget, older than an hour. */
const MKTEMP_STALE_MS = 24 * 60 * 60 * 1000;
const MKTEMP_IN_USE_MS = 60 * 60 * 1000;
/**
 * What boros's tests (and its own short-lived work) name their temporary folders: `boros-<name>-XXXXXX`. Older than a
 * day, a killed run left it behind.
 */
const TEST_FOLDER = /^boros-[\w-]+-[A-Za-z0-9]{6}$/;
const TEST_STALE_MS = 24 * 60 * 60 * 1000;
const DONE: ReadonlySet<CardStatus> = new Set<CardStatus>(["done", "cancelled"]);

interface Candidate {
  category: Category;
  path: string;
  mtimeMs: number;
  why: string;
  /** Whether a session or card uses it now: asked again right before an over-budget removal. */
  inUse?: () => boolean;
}

function children(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (e) {
    if (typeof e === "object" && e !== null && "code" in e && e.code === "ENOENT") return [];
    throw e;
  }
}

function mtime(path: string): number {
  return lstatSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    // Not created yet: nothing under it to resolve either.
    return resolve(path);
  }
}

/**
 * Keeps boros's disk use bounded (principle 9, HEART-42). Every hour it removes leftovers: temporary folders of
 * ended sessions, agent temp folders of cards no longer running and abandoned mktemp leftovers, worktrees of done or
 * cancelled cards, transcripts past the retention; it rotates heart logs over the size cap. Then it measures boros's
 * footprint and, over the budget, deletes the oldest removable items first and notifies once. It never touches
 * anything outside the state folder and the agent temp roots, except boros test folders older than a day in the
 * shared temp folders.
 */
export class Janitor {
  private last: Footprint | null = null;
  private sweeping: Promise<SweepReport> | null = null;

  constructor(private readonly d: JanitorDeps) {}

  /** The footprint the last sweep measured, or null before the first one. */
  footprint(): Footprint | null {
    return this.last;
  }

  /** One sweep; a sweep asked for while one runs gets that one's report. */
  sweep(): Promise<SweepReport> {
    this.sweeping ??= this.run().finally(() => {
      this.sweeping = null;
    });
    return this.sweeping;
  }

  private async run(): Promise<SweepReport> {
    const removed: Removal[] = [];
    for (const c of this.leftovers())
      if (this.remove(c.path)) removed.push({ category: c.category, path: c.path, why: c.why });
    removed.push(...(await this.oldTestFolders()));
    removed.push(...(await this.oldWorktrees()));
    removed.push(
      ...this.d
        .pruneTranscripts()
        .map((path) => ({ category: "transcripts" as const, path, why: "transcript past the retention" })),
    );
    const rotated = this.rotateLogs();
    let footprint = await this.measure();
    const overBudget: Removal[] = [];
    const budget = this.d.settings().budgetGb * 1024 ** 3;
    if (footprint.total > budget) {
      const candidates = this.underPressure().sort((a, b) => a.mtimeMs - b.mtimeMs);
      // Sizes are measured first: sessions and cards may start while they are, so each candidate is checked again
      // just before it goes, with no await in between.
      const sizes = await Promise.all(candidates.map((c) => diskUsage(c.path)));
      // A candidate's size on its own is the most its removal can free: APFS clones count only once in the total
      // (in the store), so a folder or store that shares them frees less. The sizes only say when to measure again.
      let least = footprint.total;
      let stale = false;
      for (const [i, c] of candidates.entries()) {
        if (least <= budget) {
          footprint = await this.measure();
          least = footprint.total;
          stale = false;
          if (least <= budget) break;
        }
        if (c.inUse?.() || !this.remove(c.path)) continue;
        overBudget.push({ category: c.category, path: c.path, why: c.why });
        least -= sizes[i] ?? 0;
        stale = true;
      }
      if (stale) footprint = await this.measure();
      this.notifyBudget(overBudget, footprint, budget);
    }
    this.last = footprint;
    return { removed, overBudget, rotated, footprint };
  }

  private measure(): Promise<Footprint> {
    const { dirs } = this.d;
    return measure(
      {
        worktrees: [dirs.worktrees],
        stores: [dirs.stores],
        temp: [dirs.sessionTemp, ...dirs.agentTemp],
        transcripts: [dirs.transcripts],
        logs: this.logDirs(),
      },
      this.d.now(),
      this.archiveDir(),
    );
  }

  private archiveDir(): string {
    return this.d.dirs.archive ?? archiveIn(this.d.dirs.home);
  }

  /** Whether `path` is the archive or lies inside it: the janitor never deletes it (HEART-162). */
  private archived(path: string): boolean {
    const p = resolve(path);
    const archive = resolve(this.archiveDir());
    return p === archive || p.startsWith(`${archive}${sep}`) || archive.startsWith(`${p}${sep}`);
  }

  /** The folders holding logs: boros's own and the heart's output. */
  private logDirs(): string[] {
    const { logs, heartLogs } = this.d.dirs;
    return heartLogs ? [logs, heartLogs] : [logs];
  }

  /**
   * Whether `path` lies strictly inside the state folder, an agent temp root or the heart's logs folder: the only
   * places it may delete.
   */
  private owned(path: string): boolean {
    const p = resolve(path);
    const { home, agentTemp, heartLogs } = this.d.dirs;
    return [home, ...agentTemp, ...(heartLogs ? [heartLogs] : [])].some((root) =>
      p.startsWith(`${resolve(root)}${sep}`),
    );
  }

  private remove(path: string): boolean {
    if (this.archived(path)) {
      this.d.warn?.(`janitor: refused to remove ${path}, which holds the archive`);
      return false;
    }
    if (!this.owned(path)) {
      this.d.warn?.(`janitor: refused to remove ${path}, outside boros's folders`);
      return false;
    }
    try {
      rmSync(path, { recursive: true, force: true, maxRetries: 3 });
      return true;
    } catch (e) {
      this.d.warn?.(`janitor: could not remove ${path}: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }

  /** Folder names agent runtimes give the worktrees of running cards (as configured and resolved). */
  private runningTempNames(): { prefixes: string[]; running: Set<string> } {
    const roots = [...new Set([resolve(this.d.dirs.worktrees), real(this.d.dirs.worktrees)])];
    const running = new Set<string>();
    for (const key of this.d.runningCards())
      for (const root of roots) running.add(cwdFolderName(join(root, worktreeKey(key))));
    return { prefixes: roots.map((r) => `${cwdFolderName(r)}-`), running };
  }

  /** Temporary leftovers removed every hour. */
  private leftovers(): Candidate[] {
    const { dirs } = this.d;
    const now = this.d.now().getTime();
    const live = this.d.liveSessions();
    const out: Candidate[] = [];
    for (const name of children(dirs.sessionTemp))
      if (!live.has(name))
        out.push({
          category: "temp",
          path: join(dirs.sessionTemp, name),
          mtimeMs: 0,
          why: "temp folder of an ended session",
        });
    const { prefixes, running } = this.runningTempNames();
    for (const root of dirs.agentTemp)
      for (const name of children(root)) {
        const path = join(root, name);
        if (prefixes.some((p) => name.startsWith(p)) && !running.has(name))
          out.push({
            category: "temp",
            path,
            mtimeMs: 0,
            why: "agent temp folder of a card no longer running",
          });
        else if (MKTEMP.test(name) && now - mtime(path) > MKTEMP_STALE_MS)
          out.push({ category: "temp", path, mtimeMs: 0, why: "mktemp leftover untouched for a day" });
      }
    return out;
  }

  /**
   * Removes test folders older than a day from the shared and agent temp folders. Only a real folder directly in one of
   * them, never a file or a link. Removed without blocking: a first sweep may find thousands.
   */
  private async oldTestFolders(): Promise<Removal[]> {
    const { sharedTemp = [tmpdir()], agentTemp } = this.d.dirs;
    const now = this.d.now().getTime();
    const out: Removal[] = [];
    for (const root of new Set([...sharedTemp, ...agentTemp].map(real)))
      for (const name of children(root)) {
        if (!TEST_FOLDER.test(name)) continue;
        const path = join(root, name);
        const s = lstatSync(path, { throwIfNoEntry: false });
        if (!s?.isDirectory() || now - s.mtimeMs <= TEST_STALE_MS) continue;
        try {
          await rm(path, { recursive: true, force: true, maxRetries: 3 });
          out.push({ category: "temp", path, why: "boros test folder untouched for a day" });
        } catch (e) {
          this.d.warn?.(`janitor: could not remove ${path}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    return out;
  }

  private async oldWorktrees(): Promise<Removal[]> {
    const running = this.d.runningCards();
    const out: Removal[] = [];
    for (const project of children(this.d.dirs.worktrees))
      for (const card of children(join(this.d.dirs.worktrees, project))) {
        const id = this.d.cardStatus(project, card) ? card : cardIdOfFolder(card);
        const status = this.d.cardStatus(project, id);
        if (!status || !DONE.has(status) || running.has(`${project}/${id}`)) continue;
        // Never the worktree of a card with a stored checkpoint, whatever its status says (HEART-22).
        if (this.d.checkpointed?.().has(`${project}/${id}`)) continue;
        const path = join(this.d.dirs.worktrees, project, card);
        // A link is not a worktree boros made: what it points at may lie anywhere.
        if (!this.owned(path) || !lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) continue;
        try {
          await this.d.removeWorktree(project, card, path);
        } catch (e) {
          this.d.warn?.(
            `janitor: worktree of ${project}/${card} kept: ${e instanceof Error ? e.message : e}`,
          );
        }
        if (!existsSync(path)) out.push({ category: "worktrees", path, why: `worktree of a ${status} card` });
      }
    return out;
  }

  /**
   * A heart log over the cap is copied to `<name>.1` (replacing the previous copy) and emptied in place: launchd
   * keeps the file open in append mode, so renaming it would not stop it growing.
   */
  private rotateLogs(): string[] {
    const cap = this.d.settings().logMaxMb * 1024 ** 2;
    const out: string[] = [];
    for (const dir of this.logDirs())
      for (const name of children(dir)) {
        if (!name.endsWith(".log")) continue;
        const path = join(dir, name);
        const s = lstatSync(path, { throwIfNoEntry: false });
        if (!s?.isFile() || s.size <= cap || !this.owned(path)) continue;
        copyFileSync(path, `${path}.1`);
        truncateSync(path, 0);
        out.push(path);
      }
    return out;
  }

  /** What may go when boros is over its budget: nothing a running session or card uses. */
  private underPressure(): Candidate[] {
    const { dirs } = this.d;
    const now = this.d.now().getTime();
    const live = this.d.liveSessions();
    const runningIn = (project: string) =>
      [...this.d.runningCards()].some((k) => k.split("/")[0] === project);
    const out: Candidate[] = [];
    for (const root of dirs.agentTemp)
      for (const name of children(root)) {
        const path = join(root, name);
        const at = mtime(path);
        if (MKTEMP.test(name) && now - at > MKTEMP_IN_USE_MS)
          out.push({ category: "temp", path, mtimeMs: at, why: "mktemp leftover" });
      }
    for (const name of children(dirs.transcripts)) {
      const path = join(dirs.transcripts, name);
      const session = name.replace(/\.jsonl$/, "");
      if (!live.has(session))
        out.push({
          category: "transcripts",
          path,
          mtimeMs: mtime(path),
          why: "oldest transcript",
          inUse: () => this.d.liveSessions().has(session),
        });
    }
    for (const dir of this.logDirs())
      for (const name of children(dir))
        if (name.endsWith(".log.1")) {
          const path = join(dir, name);
          out.push({ category: "logs", path, mtimeMs: mtime(path), why: "rotated log" });
        }
    for (const project of children(dirs.stores)) {
      if (runningIn(project)) continue;
      for (const tool of children(join(dirs.stores, project))) {
        const path = join(dirs.stores, project, tool);
        out.push({
          category: "stores",
          path,
          mtimeMs: mtime(path),
          why: `package store of ${project}`,
          inUse: () => runningIn(project),
        });
      }
    }
    return out;
  }

  /**
   * One notification per sweep that deleted something to get under the budget. A footprint that stays over it with
   * nothing left to delete is only logged: notifying every hour would say the same thing again.
   */
  private notifyBudget(removed: Removal[], after: Footprint, budget: number): void {
    const usage = `boros uses ${formatBytes(after.total)} of its ${formatBytes(budget)} budget`;
    if (removed.length === 0) {
      this.d.warn?.(`janitor: ${usage}, and nothing more may be removed while it runs`);
      return;
    }
    const still = after.total > budget ? " (still over: what is left is in use)" : "";
    const lines = removed.map((r) => `- ${r.why}: ${r.path}`);
    this.d.notify(
      `Disk budget: removed ${removed.length} oldest item${removed.length === 1 ? "" : "s"}`,
      [`Now ${usage}${still}.`, ...lines].join("\n").slice(0, 1000),
    );
  }
}
