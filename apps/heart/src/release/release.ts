import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EventName } from "@boros/shared";
import { z } from "zod";
import { Git } from "../git";
import {
  brainEntries,
  hasSection,
  insertSection,
  releaseNotes,
  renderSection,
  stableSection,
} from "./changelog";
import { StepDeadlines, StepTimeout } from "./deadline";
import type { CheckState, ReleaseHost } from "./host";
import {
  type Commit,
  compareVersions,
  formatVersion,
  isStable,
  latestTag,
  nextVersion,
  parseCommit,
  parseTag,
  RELEASE_SUBJECT,
  releasable,
  type Version,
} from "./version";

export const CHANGELOG_FILE = "CHANGELOG.md";
export const BRAIN_CHANGELOG_FILE = "brain/CHANGELOG.md";
/** Unreleased brain changes, one fragment per card (brain/changelog.d/README.md). */
export const BRAIN_FRAGMENTS_DIR = "brain/changelog.d";

/** The repository boros releases: its checkout and its GitHub name. */
export interface ReleaseTarget {
  project: string;
  path: string;
  github: string;
}

export interface ReleaseDeps {
  host: ReleaseHost;
  /** The repository to release, or null while boros's own project is not registered. */
  target: () => ReleaseTarget | null;
  /** Where the release pull request's worktree is made. */
  worktreesDir: string;
  /** The daily release time, local HH:MM. */
  dailyAt: () => string;
  kvGet: (key: string) => string | null;
  kvSet: (key: string, value: string) => void;
  notify: (event: EventName, title: string, body: string, url?: string) => void;
  /** A failure of the release code itself (not of CI): reported, and the release is retried later. */
  problem: (e: unknown, where: string) => void;
  /** Merges into the repository one at a time with the cards'. */
  mergeLock?: <T>(fn: () => Promise<T>) => Promise<T>;
  now: () => Date;
  /** How often to look at the release pull request's CI (ms). */
  checksPollMs?: number;
  /** How long the release pull request's CI may take before the release is given up and retried (ms). */
  checksTimeoutMs?: number;
  /** How long to wait before trying again after main was not green, nothing was releasable or a step failed (ms). */
  retryMs?: number;
  /** How long a daily release must run healthy before it is promoted to the next stable release (hours). */
  stableAfterHours?: () => number;
  /** The release tag the heart booted on, or null when it does not run a release. */
  running?: () => Promise<string | null>;
  /** Release tags that were rolled back or refused (release-blocked.json). */
  blocked?: () => string[];
  /** Release tags that had a boot that did not become healthy (the deploy guard records them). */
  bootFailed?: (tag: string) => boolean;
  /** Whether boros's main is red now. */
  mainRed?: () => boolean;
  /** A promotion or a major release, for the digest; a promotion can be undone from there. */
  record?: (event: ReleaseEvent) => void;
  /** How long a due patch release collects merges before it goes out (ms; 0: at once). */
  patchBatchMs?: () => number;
  /** How often main is looked at for commits that make a patch release due (ms). */
  scanMs?: number;
  /**
   * How long one step of a release (a git or GitHub call, the wait for the merge lock) may take before the release is
   * abandoned and tried again on the next tick (minutes, `release.stepTimeoutMinutes`; FIX-246).
   */
  stepTimeoutMinutes?: () => number;
}

/** A patch release waiting for its batch window to close (FIX-230): when it goes out, and for how many merges. */
export interface PatchBatch {
  applyAt: Date;
  merges: number;
}

/**
 * Why a batched patch release whose window closed (or that the user asked for now) has not gone out yet (boros#1390):
 * main's CI was not green and the release waits for its next look (`main_ci`), a failed step waits for its retry
 * (`retry`), a release pull request is under way (`in_progress`), or nothing in the release service holds it and it
 * starts on the next tick (`starting`). `until` is when the next try is. The heart may name a hold of its own instead of
 * `starting` (`kill_switch`, `offline`): the tick starts no release then.
 */
export interface BatchWait {
  reason: "main_ci" | "retry" | "in_progress" | "starting" | "kill_switch" | "offline";
  until?: Date;
}

/**
 * What `boros release now` (or Update now) did: asked for, already asked for, nothing batched (no patch release waits
 * for its batch window), or the batch the request named is no longer the one batched (it went out or was replaced).
 */
export type ReleaseNowOutcome = "requested" | "already" | "nothing" | "changed";

/** What the digest records about releases (HEART-110). */
export type ReleaseEvent =
  | { kind: "promoted"; tag: string; from: string; detail: string }
  | { kind: "major"; tag: string; detail: string };

/**
 * The daily release the heart runs, and since when (ISO): it becomes stable after `stableAfterHours` without a strike.
 * `done` once it was promoted, undone or overtaken by a newer release.
 */
const Window = z.object({
  tag: z.string(),
  since: z.string(),
  strike: z.string().nullable(),
  done: z.boolean(),
});
type Window = z.infer<typeof Window>;

const KEY_LAST = "release:last-at";
const KEY_PATCH = "release:patch-due";
const KEY_RETRY = "release:retry-at";
const KEY_PENDING = "release:pending";
const KEY_MAJOR = "release:major-due";
const KEY_WINDOW = "release:window";
const KEY_BATCH = "release:patch-batch";
/**
 * The user's Update now (boros#1390): when it was asked for and the batched commits it asked for. The batch window
 * counts as closed while one of those commits is still unreleased; a commit that is not in the released commit keeps its
 * own window.
 */
const KEY_NOW = "release:batch-now";
const NowRequest = z.object({ at: z.string(), shas: z.array(z.string()) });
type NowRequest = z.infer<typeof NowRequest>;
/** Why the last try ended in a retry pause: main's CI not green (`not_green`), or anything else. */
const KEY_RETRY_WHY = "release:retry-why";
/** The release step last abandoned past its deadline, until a release goes through again (FIX-246). */
const KEY_ABANDONED = "release:abandoned";
const DEFAULT_STEP_TIMEOUT_MINUTES = 20;
const DEFAULT_STABLE_AFTER_HOURS = 96;

const CHECKS_POLL_MS = 30_000;
const CHECKS_TIMEOUT_MS = 2 * 60 * 60_000;
const RETRY_MS = 10 * 60_000;
const PATCH_BATCH_MS = 60 * 60_000;
const SCAN_MS = 5 * 60_000;

/**
 * Paths whose change cannot wait for the batch window (ADR 0078): the code that applies updates and the code that
 * recovers cards, as for a self-update (FIX-128).
 */
const URGENT_PATHS = ["apps/heart/src/update/", "apps/heart/src/pipeline/recovery"];

/**
 * The unreleased commits on main that make a patch release due, each with the time the heart first saw it (ISO):
 * the batch window opens at the oldest one.
 */
const Batch = z.object({ seen: z.record(z.string(), z.string()) });
type Batch = z.infer<typeof Batch>;

/** A commit on main with the files it changed. */
type MainCommit = Commit & { files: string[] };

/** Whether a commit makes a patch release due: a fix or perf, or a change to the heart (FIX-230). */
export function patchWorthy(c: Pick<MainCommit, "subject" | "body" | "files">): boolean {
  if (RELEASE_SUBJECT.test(c.subject)) return false;
  const type = parseCommit(c)?.type;
  return type === "fix" || type === "perf" || c.files.some((f) => f.startsWith("apps/heart/"));
}

/** Whether a commit changes the update or recovery code, which is released at once (ADR 0078). */
export function urgentChange(files: string[]): boolean {
  return files.some((f) => URGENT_PATHS.some((p) => f.startsWith(p)));
}

/** A release whose pull request is open: kept so a restart continues it. */
const Pending = z.object({
  tag: z.string(),
  branch: z.string(),
  pr: z.number().int(),
  url: z.string(),
  notes: z.string(),
  /** When the release was prepared (ISO): patch requests made after it still need a release. */
  startedAt: z.string(),
  /**
   * The main commit the version and changelog were computed from, and main's name: the pull request merges only
   * while main is still there. Absent on a release prepared before it was recorded: it is prepared again.
   */
  base: z.string().optional(),
  baseBranch: z.string().optional(),
  /** A major release asked for by the user; absent: a daily or patch release. */
  kind: z.enum(["daily", "major"]).optional(),
  /**
   * The commits that make a patch release due among those this release was computed from (shas): they leave the batch
   * when it goes out and git cannot say what the released commit contains (boros#1350). Absent on a release prepared
   * before they were recorded.
   */
  covered: z.array(z.string()).optional(),
});
type Pending = z.infer<typeof Pending>;

const Abandoned = z.object({ step: z.string(), minutes: z.number(), at: z.string() });

export type ReleaseOutcome =
  | { kind: "released"; tag: string }
  | { kind: "promoted"; tag: string; from: string }
  | { kind: "nothing" }
  | { kind: "not_green"; state: CheckState }
  /** main moved while the release pull request waited: it was closed, and the next tick prepares it again. */
  | { kind: "superseded"; tag: string }
  /** The release was due only by an Update now whose commits were released meanwhile: nothing is opened or retried. */
  | { kind: "answered" }
  | { kind: "failed"; why: string };

function minutes(hhmm: string): number {
  const [h = "0", m = "0"] = hhmm.split(":");
  return Number(h) * 60 + Number(m);
}

/**
 * boros's own releases (ADR 0042, numbering ADR 0061): once a day after `release.dailyAt`, and as a patch release when
 * main has a fix, perf or heart commit since the last tag, merged by a card or not: it waits `release.patchBatchMinutes`
 * and goes out once for every merge in the window, or at once after a rescue, a critical card or a change to the update
 * or recovery code (ADR 0078). A release starts only from a main commit whose checks are all green and
 * with a feat, fix or perf since the last `vX.Y.Z` tag. Versions are MAJOR.STABLE.DAILY: a daily or patch release
 * bumps the third number whatever its commits; a daily the heart ran `release.stableAfterHours` without a strike (a
 * rollback, a rescue, a failed boot, a red main) is promoted to the next STABLE on the same commit; only the user's
 * command moves MAJOR. A `chore(release)` pull request adds the section to CHANGELOG.md and merges after green CI;
 * then the merge commit is tagged and a GitHub release published. A failure is notified and the release retried;
 * nothing is tagged.
 */
export class ReleaseService {
  private running: Promise<void> | null = null;
  /** Which run `running` is: a run abandoned past a step's deadline must not touch the state of the next. */
  private runId = 0;
  private readonly deadlines: StepDeadlines;
  /** The release tag this heart booted on; undefined until read. */
  private runningTag: string | null | undefined;
  /** When main was last looked at for commits that make a patch release due (ms); 0: not yet. */
  private lastScan = 0;
  /** A card merged into boros: main is looked at on the next tick. */
  private scanRequested = false;

  constructor(private readonly d: ReleaseDeps) {
    this.deadlines = new StepDeadlines(
      () => d.now().getTime(),
      () => (d.stepTimeoutMinutes?.() ?? DEFAULT_STEP_TIMEOUT_MINUTES) * 60_000,
    );
    void (d.running?.() ?? Promise.resolve(null))
      .then((tag) => {
        this.runningTag = tag;
      })
      .catch((e: unknown) => d.problem(e, "reading the running release"));
  }

  /** The user's command: the next release is the next major, at once once main is green. */
  async requestMajor(): Promise<string> {
    const target = this.d.target();
    if (!target) throw new Error("boros's own project is not registered: there is nothing to release");
    const git = new Git(target.path);
    await git.tryRun("fetch", "origin", "--tags");
    const last = latestTag((await git.run("tag", "--list", "v*")).split("\n"));
    if (!this.d.kvGet(KEY_MAJOR)) this.d.kvSet(KEY_MAJOR, this.d.now().toISOString());
    this.d.kvSet(KEY_RETRY, "");
    return `v${formatVersion(nextVersion(last?.version ?? null, "major"))}`;
  }

  /** Whether a major release was asked for and is not released yet. */
  majorDue(): boolean {
    return !!this.d.kvGet(KEY_MAJOR);
  }

  /** Something that disproves the running release happened (a rescue): it is not promoted. */
  strike(why: string): void {
    const w = this.window();
    if (w && !w.strike && !w.done) this.setWindow({ ...w, strike: why });
  }

  /** The window of the release the heart runs, if any. */
  window(): Window | null {
    const raw = this.d.kvGet(KEY_WINDOW);
    if (!raw) return null;
    const parsed = Window.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  }

  private setWindow(w: Window): void {
    this.d.kvSet(KEY_WINDOW, JSON.stringify(w));
  }

  /** Follow the release the heart runs: a new one opens its window; anything that disproves it strikes it. */
  private observe(): Window | null {
    const tag = this.runningTag;
    if (!tag || !parseTag(tag)) return null;
    let w = this.window();
    if (!w || w.tag !== tag) {
      w = { tag, since: this.d.now().toISOString(), strike: null, done: false };
      this.setWindow(w);
    }
    if (w.done || w.strike) return w;
    const strike = this.d.blocked?.().includes(tag)
      ? "it was rolled back"
      : this.d.bootFailed?.(tag)
        ? "a boot failed"
        : this.d.mainRed?.()
          ? "main was red"
          : null;
    if (strike) {
      w = { ...w, strike };
      this.setWindow(w);
    }
    return w;
  }

  /** Whether the running release ran healthy long enough to be promoted. */
  private promotable(w: Window | null): w is Window {
    if (!w || w.done || w.strike) return false;
    const v = parseTag(w.tag);
    if (!v || isStable(v)) return false;
    const hours = this.d.stableAfterHours?.() ?? DEFAULT_STABLE_AFTER_HOURS;
    return this.d.now().getTime() - new Date(w.since).getTime() >= hours * 3_600_000;
  }

  /**
   * A merge that cannot wait for the batch window (a rescue, a critical card, a change to the update or recovery
   * code): a patch release is due at once (ADR 0078).
   */
  patchDue(): void {
    if (!this.d.kvGet(KEY_PATCH)) this.d.kvSet(KEY_PATCH, this.d.now().toISOString());
    // A patch does not wait for a retry pause meant for the daily release.
    this.d.kvSet(KEY_RETRY, "");
  }

  /**
   * A card merged into boros: main is looked at on the next tick, and a fix, perf or heart change in it joins the
   * patch release's batch (FIX-230).
   */
  merged(): void {
    this.scanRequested = true;
  }

  /**
   * The patch release waiting for its batch window, or null when none waits (none due, or due at once). The window
   * runs from the oldest merge in the batch (ADR 0078), and the time is never earlier than the last release: a merge
   * that a release left out is due right after it, never before it (boros#1350).
   */
  patchBatch(): PatchBatch | null {
    if (this.d.kvGet(KEY_PATCH)) return null;
    const batch = this.batch();
    const times = batch ? Object.values(batch.seen).map((t) => new Date(t).getTime()) : [];
    if (times.length === 0) return null;
    const batchMs = this.d.patchBatchMs?.() ?? PATCH_BATCH_MS;
    const last = new Date(this.d.kvGet(KEY_LAST) ?? "").getTime();
    const due = Math.min(...times) + batchMs;
    return { applyAt: new Date(Number.isNaN(last) ? due : Math.max(due, last)), merges: times.length };
  }

  /**
   * What stays in the batch once a release went out at `commit`: the merges that commit does not contain. The released
   * commit decides, not what the heart knew when it prepared the release or when it first saw a merge: a restart can
   * see a shipped merge only after the release was prepared, and a release pull request someone else merged ships what
   * landed on main until then (boros#1350). When git cannot say (the commit is not in the checkout), the commits the
   * release was computed from leave; without those the batch stays, and the next look at main settles it.
   */
  private async unreleased(target: ReleaseTarget, p: Pending, commit: string): Promise<Batch["seen"]> {
    const seen = Object.entries(this.batch()?.seen ?? {}).filter(([sha]) => /^[0-9a-f]{7,64}$/.test(sha));
    if (seen.length === 0) return {};
    const git = new Git(target.path);
    await this.at("fetching the released commit", () => git.tryRun("fetch", "origin", "--tags"));
    const outside = await this.at("reading what the release shipped", () =>
      git.tryRun("rev-list", ...seen.map(([sha]) => sha), "--not", commit),
    );
    const left = outside.ok ? new Set(outside.out.split("\n").map((l) => l.trim())) : null;
    const covered = new Set(p.covered ?? []);
    return Object.fromEntries(seen.filter(([sha]) => (left ? left.has(sha) : !covered.has(sha))));
  }

  private batch(): Batch | null {
    const raw = this.d.kvGet(KEY_BATCH);
    if (!raw) return null;
    try {
      const parsed = Batch.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      // An unreadable batch is rebuilt by the next look at main.
      return null;
    }
  }

  /**
   * The user's Update now (boros#1390): the batched patch release goes out at once, through the same path as a closed
   * batch window, so main's CI, the release pull request's CI and the updater's drain still apply. Asking again starts
   * nothing more. With no patch release waiting for its window, nothing starts: that is also so while a patch release
   * is due at once (a rescue, a critical card, a change to the update or recovery code), which is no batch, whatever
   * commits the look at main collected (`patchBatch()` is null then, and the board shows no batch).
   */
  releaseNow(batch?: string): ReleaseNowOutcome {
    if (this.patchBatch() === null) return "nothing";
    // A tap on a board that still showed a batch already gone must not close the window of the batch that replaced it.
    if (batch !== undefined && batch !== this.batchId()) return "changed";
    if (this.nowRequested()) return "already";
    const shas = Object.keys(this.batch()?.seen ?? {});
    this.d.kvSet(KEY_NOW, JSON.stringify({ at: this.d.now().toISOString(), shas } satisfies NowRequest));
    // The user's request does not wait for a retry pause: the next tick tries again.
    this.d.kvSet(KEY_RETRY, "");
    this.d.kvSet(KEY_RETRY_WHY, "");
    return "requested";
  }

  /**
   * Which batch is waiting, for Update now to name the one it was shown (boros#1390): the commit of its oldest merge,
   * the one its window runs from (ADR 0078); null when no patch release waits for its window. A merge joining the batch
   * keeps it; a release that ships that merge ends it, and what is batched next has another.
   */
  batchId(): string | null {
    if (this.patchBatch() === null) return null;
    const seen = Object.entries(this.batch()?.seen ?? {}).map(([sha, at]) => ({
      sha,
      at: new Date(at).getTime(),
    }));
    seen.sort((a, b) => a.at - b.at || a.sha.localeCompare(b.sha));
    return seen[0]?.sha ?? null;
  }

  private nowRequest(): NowRequest | null {
    const raw = this.d.kvGet(KEY_NOW);
    if (!raw) return null;
    try {
      const parsed = NowRequest.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      // An unreadable request is dropped by the next look at the batch.
      return null;
    }
  }

  /** Whether the user asked for the batched patch release now and a commit it asked for is still unreleased. */
  nowRequested(): boolean {
    const req = this.nowRequest();
    if (!req || this.patchBatch() === null) return false;
    const seen = this.batch()?.seen ?? {};
    return req.shas.some((sha) => sha in seen);
  }

  /** The Update now request ends once none of the commits it asked for is among the `unreleased` ones. */
  private settleNow(unreleased: (sha: string) => boolean): void {
    const req = this.nowRequest();
    if (this.d.kvGet(KEY_NOW) && !req?.shas.some(unreleased)) this.d.kvSet(KEY_NOW, "");
  }

  /**
   * Why the batched patch release waits once its window closed or the user asked for it now; null while the window is
   * open or when nothing is batched (boros#1390).
   */
  batchWait(): BatchWait | null {
    const batch = this.patchBatch();
    if (!batch) return null;
    const now = this.d.now().getTime();
    if (!this.nowRequested() && now < batch.applyAt.getTime()) return null;
    // A pause before the next try comes first: a failed step can leave its release pull request recorded, and nothing
    // looks at it until the pause ends.
    const retryAt = Number(this.d.kvGet(KEY_RETRY) || 0);
    if (now < retryAt)
      return {
        reason: this.d.kvGet(KEY_RETRY_WHY) === "not_green" ? "main_ci" : "retry",
        until: new Date(retryAt),
      };
    if (this.pending()) return { reason: "in_progress" };
    return { reason: "starting" };
  }

  private batchDue(): boolean {
    const batch = this.patchBatch();
    return batch !== null && (this.nowRequested() || this.d.now().getTime() >= batch.applyAt.getTime());
  }

  private scanDue(): boolean {
    return this.scanRequested || this.d.now().getTime() - this.lastScan >= (this.d.scanMs ?? SCAN_MS);
  }

  /**
   * Look at main for commits since the last release that make a patch release due, whether a card merged them or
   * not: each joins the batch, and one that changes the update or recovery code makes it due at once.
   */
  private async scan(target: ReleaseTarget): Promise<void> {
    this.scanRequested = false;
    this.lastScan = this.d.now().getTime();
    const git = new Git(target.path);
    await this.at("fetching main and tags", () => git.run("fetch", "origin", "--tags"));
    const branch = await this.at("reading the default branch", () => git.defaultBranch());
    const head = await this.at("reading main", () => git.run("rev-parse", `origin/${branch}`));
    const tagList = await this.at("listing tags", () => git.run("tag", "--list", "v*", "--merged", head));
    const last = latestTag(tagList ? tagList.split("\n") : []);
    const worthy = (await this.commits(git, last ? `${last.tag}..${head}` : head)).filter(patchWorthy);
    const before = this.batch()?.seen ?? {};
    const now = this.d.now().toISOString();
    const seen: Record<string, string> = {};
    let urgent = false;
    for (const c of worthy) {
      const known = before[c.sha];
      seen[c.sha] = known ?? now;
      if (!known && urgentChange(c.files)) urgent = true;
    }
    this.d.kvSet(KEY_BATCH, worthy.length > 0 ? JSON.stringify({ seen }) : "");
    // An Update now whose commits were released must not make a later batch due at once.
    this.settleNow((sha) => sha in seen);
    if (urgent) this.patchDue();
  }

  /** Whether a release is being prepared, waited for or published. */
  isBusy(): boolean {
    return this.running !== null;
  }

  /** The release under way, if any (tests wait for it). */
  settled(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  /**
   * Whether a release is due now: a major, a patch due at once or whose batch window closed, or the day's release
   * once its time has passed.
   */
  due(): boolean {
    return !!this.d.kvGet(KEY_MAJOR) || !!this.d.kvGet(KEY_PATCH) || this.batchDue() || this.dailyDue();
  }

  private dailyDue(): boolean {
    const now = this.d.now();
    const at = new Date(now);
    const mins = minutes(this.d.dailyAt());
    at.setHours(Math.floor(mins / 60), mins % 60, 0, 0);
    if (now.getTime() < at.getTime()) return false;
    const last = this.d.kvGet(KEY_LAST);
    return !last || new Date(last).getTime() < at.getTime();
  }

  /** Called on each tick: starts a due release, or continues one under way, in the background. */
  maybeRelease(): void {
    if (this.running) {
      // A step that never answers would keep this release, and every later one, under way until a restart.
      if (!this.deadlines.overdue()) return;
      this.abandon();
    }
    const target = this.d.target();
    if (!target) return;
    const window = this.observe();
    const retryAt = Number(this.d.kvGet(KEY_RETRY) || 0);
    if (this.d.now().getTime() < retryAt) return;
    const scan = this.scanDue();
    if (!scan && this.pending() === null && !this.due() && !this.promotable(window)) return;
    // null: nothing was tried, so nothing is retried later.
    const step = async (): Promise<ReleaseOutcome | null> => {
      if (scan) await this.scan(target);
      const release = this.pending() !== null || this.due();
      if (release) {
        const outcome = await this.run();
        // A due daily with nothing to release must not starve the promotion of the release running.
        if (outcome.kind !== "nothing") return outcome;
        return this.promotable(window) ? this.promote(target, window) : outcome;
      }
      return this.promotable(window) ? this.promote(target, window) : null;
    };
    const id = ++this.runId;
    this.running = step()
      .then((outcome) => {
        if (id !== this.runId) return;
        // A superseded release is prepared again on the next tick, from the new main.
        if (
          outcome !== null &&
          outcome.kind !== "released" &&
          outcome.kind !== "superseded" &&
          outcome.kind !== "answered" &&
          outcome.kind !== "promoted"
        )
          this.retryLater(outcome.kind);
      })
      .catch((e: unknown) => {
        // Abandoned on the tick: that tick recorded it and started the next run.
        if (id !== this.runId) return;
        if (e instanceof StepTimeout) return this.recordAbandoned(e);
        this.retryLater("failed");
        this.d.problem(e, "release");
      })
      .finally(() => {
        if (id === this.runId) this.running = null;
      });
  }

  /** The run under way is given up past a step's deadline: its steps stop, and the release is tried again now. */
  private abandon(): void {
    const timeout = this.deadlines.abandon();
    this.runId++;
    this.running = null;
    if (timeout) this.recordAbandoned(timeout);
  }

  private recordAbandoned(e: StepTimeout): void {
    const minutes = Math.floor(e.ranMs / 60_000);
    this.d.kvSet(
      KEY_ABANDONED,
      JSON.stringify({ step: e.step, minutes, at: this.d.now().toISOString() } satisfies z.infer<
        typeof Abandoned
      >),
    );
    // Retried on the next tick: a hung call is no reason to wait (a pending pull request is looked at again).
    this.d.kvSet(KEY_RETRY, "");
    this.d.notify(
      "heart.problem",
      "A release step ran too long",
      `The release step "${e.step}" ran ${minutes} min, past its deadline: boros abandoned it and tries the release again on the next tick.`,
    );
  }

  /**
   * One sentence on a release step running too long, for the stuck-update alert: the step under way for a minute or
   * more, else the last step abandoned since a release last went through; "" when neither.
   */
  stepNote(): string {
    const current = this.running ? this.deadlines.current() : null;
    const ran = current ? this.d.now().getTime() - current.since : 0;
    if (current && ran >= 60_000)
      return `Release step "${current.step}" runs for ${Math.floor(ran / 60_000)} min.`;
    const raw = this.d.kvGet(KEY_ABANDONED);
    if (!raw) return "";
    const parsed = Abandoned.safeParse(JSON.parse(raw));
    return parsed.success
      ? `Release step "${parsed.data.step}" ran ${parsed.data.minutes} min and was abandoned.`
      : "";
  }

  /** Runs one await of a release under the step deadline. */
  private at<T>(step: string, work: () => Promise<T>): Promise<T> {
    return this.deadlines.step(step, work);
  }

  /** The next try waits `retryMs`; `why` (an outcome's kind) tells the update line what it waits for. */
  private retryLater(why: string): void {
    this.d.kvSet(KEY_RETRY, String(this.d.now().getTime() + (this.d.retryMs ?? RETRY_MS)));
    this.d.kvSet(KEY_RETRY_WHY, why);
  }

  private pending(): Pending | null {
    const raw = this.d.kvGet(KEY_PENDING);
    if (!raw) return null;
    const parsed = Pending.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  }

  /** Prepare and cut a due release, or continue the one under way. */
  async run(): Promise<ReleaseOutcome> {
    const target = this.d.target();
    if (!target) return { kind: "nothing" };
    const pending = this.pending() ?? (await this.prepare(target));
    if (!("pr" in pending)) return pending;
    return this.finish(target, pending);
  }

  /** Open the release pull request from main, when main is green and has releasable commits. */
  private async prepare(target: ReleaseTarget): Promise<Pending | ReleaseOutcome> {
    const startedAt = this.d.now().toISOString();
    const git = new Git(target.path);
    await this.at("fetching main and tags", () => git.run("fetch", "origin", "--tags"));
    const branch = await this.at("reading the default branch", () => git.defaultBranch());
    const base = `origin/${branch}`;
    const head = await this.at("reading main", () => git.run("rev-parse", base));
    const tagList = await this.at("listing tags", () => git.run("tag", "--list", "v*", "--merged", head));
    const last = latestTag(tagList ? tagList.split("\n") : []);
    const commits = await this.commits(git, last ? `${last.tag}..${head}` : head);
    if (this.answered(commits)) return { kind: "answered" };
    const state = await this.at("reading main's CI", () => this.d.host.checks(target.github, head));
    if (state !== "success") return { kind: "not_green", state };

    // Only the user's command makes a major; what the commits contain never decides the number (HEART-110).
    const kind = this.d.kvGet(KEY_MAJOR) ? "major" : "daily";
    if (kind === "daily" && !releasable(commits) && !commits.some(patchWorthy)) {
      // Nothing to release: a patch request is answered; the daily release looks again later.
      this.d.kvSet(KEY_PATCH, "");
      this.d.kvSet(KEY_BATCH, "");
      this.d.kvSet(KEY_NOW, "");
      return { kind: "nothing" };
    }
    const tag = `v${formatVersion(nextVersion(last?.version ?? null, kind))}`;
    const date = startedAt.slice(0, 10);
    const tags = tagList ? tagList.split("\n") : [];
    const section = renderSection(tag.slice(1), date, commits);
    const brainNow = await this.at("reading the brain changelog", () =>
      git.tryRun("show", `${head}:${BRAIN_CHANGELOG_FILE}`),
    );
    const brainBefore = last
      ? await this.at("reading the brain changelog", () =>
          git.tryRun("show", `${last.tag}:${BRAIN_CHANGELOG_FILE}`),
        )
      : null;
    const fragments = await this.brainFragments(git, last?.tag ?? null, head);
    const brain = brainEntries(
      brainBefore?.ok ? brainBefore.out : null,
      brainNow.ok ? brainNow.out : "",
      fragments,
    );
    const notes = releaseNotes(section, brain);

    const releaseBranch = `chore/release-${tag}`;
    const worktree = join(this.d.worktreesDir, target.project, `release-${tag}`);
    await this.at("making the release worktree", () => git.addWorktree(worktree, releaseBranch, head));
    try {
      const wt = new Git(worktree);
      const file = join(worktree, CHANGELOG_FILE);
      let current = existsSync(file) ? readFileSync(file, "utf8") : null;
      // A promotion tags a commit that is already merged: its section joins the changelog with the next release.
      if (current && last && isStable(last.version) && !hasSection(current, formatVersion(last.version)))
        current = insertSection(
          current,
          stableSection(
            current,
            formatVersion(last.version),
            date,
            previousStable(tags, last.version),
            last.version,
          ),
        );
      writeFileSync(file, insertSection(current, section));
      await this.at("committing the changelog", () => wt.commitAll(`chore(release): ${tag}`));
      // An earlier attempt may have left the branch on the remote: it is replaced, never merged into.
      await this.at("pushing the release branch", () => wt.push(releaseBranch, { rewritten: true }));
    } finally {
      await this.at("removing the release worktree", () => git.removeWorktree(worktree));
    }
    const body = `${section}\nboros merges this pull request after green CI, then tags its merge commit ${tag} and publishes the GitHub release.\n`;
    const pr = await this.at("opening the release pull request", () =>
      this.d.host.openPullRequest(target.github, releaseBranch, branch, `chore(release): ${tag}`, body),
    );
    const pending: Pending = {
      tag,
      branch: releaseBranch,
      pr: pr.number,
      url: pr.url,
      notes,
      startedAt,
      base: head,
      baseBranch: branch,
      kind,
      covered: commits.filter(patchWorthy).map((c) => c.sha),
    };
    this.d.kvSet(KEY_PENDING, JSON.stringify(pending));
    return pending;
  }

  /**
   * Whether an Update now was answered by someone else since the last look at main, leaving nothing due (boros#1390).
   * The batch is as old as that look (up to `scanMs`); `unreleased` is main since the last tag, freshly fetched. When
   * none of the requested commits is among them, the request ends, and what was released leaves the batch with it, so
   * neither the request nor the stale batch's window releases what merged after them early: with nothing else due, no
   * release is opened, and the next tick looks at main and batches what is there, each fix with its own window.
   */
  private answered(unreleased: MainCommit[]): boolean {
    if (!this.nowRequested()) return false;
    const left = new Set(unreleased.map((c) => c.sha));
    this.settleNow((sha) => left.has(sha));
    if (this.nowRequested()) return false;
    const seen = Object.fromEntries(
      Object.entries(this.batch()?.seen ?? {}).filter(([sha]) => left.has(sha)),
    );
    this.d.kvSet(KEY_BATCH, Object.keys(seen).length > 0 ? JSON.stringify({ seen } satisfies Batch) : "");
    this.scanRequested = true;
    return !this.due();
  }

  /**
   * The brain/changelog.d fragments at `head` that are new or changed since the `previous` tag (every one without a
   * tag), in name order: unreleased brain changes are fragments, one per card (HEART-106).
   */
  private async brainFragments(git: Git, previous: string | null, head: string): Promise<string[]> {
    const blobs = async (ref: string): Promise<Map<string, string>> => {
      const listed = await this.at("listing brain fragments", () =>
        git.tryRun("ls-tree", ref, `${BRAIN_FRAGMENTS_DIR}/`),
      );
      const out = new Map<string, string>();
      if (!listed.ok) return out;
      for (const line of listed.out.split("\n")) {
        const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line.trim());
        if (m?.[1] && m[2]?.endsWith(".md") && !m[2].endsWith("/README.md")) out.set(m[2], m[1]);
      }
      return out;
    };
    const now = await blobs(head);
    const before = previous ? await blobs(previous) : new Map<string, string>();
    const fragments: string[] = [];
    for (const [path, blob] of [...now].sort(([a], [b]) => a.localeCompare(b))) {
      if (before.get(path) === blob) continue;
      const shown = await this.at("reading a brain fragment", () => git.tryRun("cat-file", "blob", blob));
      if (shown.ok) fragments.push(shown.out);
    }
    return fragments;
  }

  /** Commits in `range`, oldest first, with the files each changed. */
  private async commits(git: Git, range: string): Promise<MainCommit[]> {
    const out = await this.at("listing commits", () =>
      git.run("log", "--reverse", "--name-only", "--format=%x1e%H%x1f%s%x1f%b%x1d", range),
    );
    return out
      .split("\x1e")
      .filter((r) => r.trim().length > 0)
      .map((r) => {
        const [header = "", names = ""] = r.split("\x1d");
        const [sha = "", subject = "", body = ""] = header.split("\x1f");
        const files = names
          .split("\n")
          .map((f) => f.trim())
          .filter((f) => f.length > 0);
        return { sha: sha.trim(), subject: subject.trim(), body: body.trim(), files };
      })
      .filter((c) => !RELEASE_SUBJECT.test(c.subject));
  }

  /** Merge the release pull request after green CI, then tag its merge commit and publish the release. */
  private async finish(target: ReleaseTarget, p: Pending): Promise<ReleaseOutcome> {
    const repo = target.github;
    const epoch = this.deadlines.epoch;
    const state = await this.at(`reading release pull request #${p.pr}`, () =>
      this.d.host.pullRequestState(repo, p.pr),
    );
    if (state === "closed")
      return this.fail(target, p, `pull request #${p.pr} was closed without merging`, false);
    if (state === "open") {
      const ci = await this.waitForChecks(repo, p.branch);
      if (ci !== "success")
        return this.fail(
          target,
          p,
          ci === "timeout" ? "its CI did not finish in time" : `its CI ended with ${ci}`,
          true,
        );
      const title = `chore(release): ${p.tag} (#${p.pr})`;
      // Under the merge lock, so no card merges between the look at main and the merge.
      const merge = async (): Promise<"merged" | "superseded" | "abandoned"> => {
        // The lock came after this run was abandoned past a deadline: the run under way now decides.
        if (this.deadlines.epoch !== epoch) return "abandoned";
        // An earlier, abandoned run's merge may have gone through after all: it is tagged, never superseded.
        const now = await this.at(`reading release pull request #${p.pr}`, () =>
          this.d.host.pullRequestState(repo, p.pr),
        );
        if (now === "merged") return "merged";
        if (!(await this.mainUnmoved(target, p))) return "superseded";
        await this.at(`merging release pull request #${p.pr}`, () => this.d.host.merge(repo, p.pr, title));
        return "merged";
      };
      const lock = this.d.mergeLock;
      try {
        const merged = await this.at("waiting for the merge lock", () => (lock ? lock(merge) : merge()));
        if (merged === "superseded") return this.supersede(target, p);
      } catch (e) {
        if (e instanceof StepTimeout) throw e;
        return this.fail(
          target,
          p,
          `it could not merge: ${e instanceof Error ? e.message : String(e)}`,
          true,
        );
      }
    }
    const sha = await this.at("reading the merge commit", () => this.d.host.mergeCommit(repo, p.pr));
    // A tag an earlier, interrupted run made is the release: it is never moved.
    const tagged = await this.at(`reading tag ${p.tag}`, () => this.d.host.tagCommit(repo, p.tag));
    if (!tagged) await this.at(`tagging ${p.tag}`, () => this.d.host.createTag(repo, p.tag, sha));
    const version = parseTag(p.tag);
    if (!(await this.at(`reading release ${p.tag}`, () => this.d.host.hasRelease(repo, p.tag))))
      await this.at(`publishing release ${p.tag}`, () =>
        this.d.host.createRelease(repo, p.tag, p.notes, { stable: version ? isStable(version) : false }),
      );

    // What this release shipped leaves the batch now, not on the next look at main, so no stale batch is shown or made
    // due; what merged after the released commit stays (boros#1350).
    const seen = await this.unreleased(target, p, tagged ?? sha);
    this.d.kvSet(KEY_LAST, this.d.now().toISOString());
    const patch = this.d.kvGet(KEY_PATCH);
    // A patch asked for while this release was prepared waits for the next one.
    if (patch && patch <= p.startedAt) this.d.kvSet(KEY_PATCH, "");
    this.d.kvSet(KEY_BATCH, Object.keys(seen).length > 0 ? JSON.stringify({ seen } satisfies Batch) : "");
    // An Update now this release answered is done; one whose commits it left out still holds for them only.
    this.settleNow((sha) => sha in seen);
    this.scanRequested = true;
    if (p.kind === "major") {
      this.d.kvSet(KEY_MAJOR, "");
      this.d.record?.({
        kind: "major",
        tag: p.tag,
        detail: `boros released the major ${p.tag} on your command: ${p.url}`,
      });
    }
    this.d.kvSet(KEY_PENDING, "");
    this.d.kvSet(KEY_RETRY, "");
    this.d.kvSet(KEY_RETRY_WHY, "");
    this.d.kvSet(KEY_ABANDONED, "");
    return { kind: "released", tag: p.tag };
  }

  /**
   * Promote the running daily release, proven for `stableAfterHours`, to the next stable one: a new tag on the same
   * commit and a GitHub release marked stable whose notes collect the dailies since the previous stable. Only while
   * it is still the newest release: a newer daily starts its own window once the heart runs it.
   */
  private async promote(target: ReleaseTarget, w: Window): Promise<ReleaseOutcome> {
    const git = new Git(target.path);
    await this.at("fetching tags", () => git.run("fetch", "origin", "--tags"));
    const tags = (await this.at("listing tags", () => git.run("tag", "--list", "v*"))).split("\n");
    const newest = latestTag(tags);
    const from = parseTag(w.tag);
    if (!from || newest?.tag !== w.tag) {
      this.setWindow({ ...w, done: true });
      return { kind: "nothing" };
    }
    const stable = nextVersion(from, "stable");
    const tag = `v${formatVersion(stable)}`;
    const sha =
      (await this.at(`reading tag ${w.tag}`, () => this.d.host.tagCommit(target.github, w.tag))) ??
      (await this.at(`reading tag ${w.tag}`, () => git.run("rev-parse", `${w.tag}^{commit}`)));
    const changelog = await this.at("reading the changelog", () =>
      git.tryRun("show", `${w.tag}:${CHANGELOG_FILE}`),
    );
    const section = stableSection(
      changelog.ok ? changelog.out : "",
      formatVersion(stable),
      this.d.now().toISOString().slice(0, 10),
      previousStable(tags, from),
      stable,
    );
    const hours = this.d.stableAfterHours?.() ?? DEFAULT_STABLE_AFTER_HOURS;
    const notes = `${section.trim()}\n\nPromotes ${w.tag} (the same commit), which ran ${hours} hours healthy.\n`;
    if (!(await this.at(`reading tag ${tag}`, () => this.d.host.tagCommit(target.github, tag))))
      await this.at(`tagging ${tag}`, () => this.d.host.createTag(target.github, tag, sha));
    if (!(await this.at(`reading release ${tag}`, () => this.d.host.hasRelease(target.github, tag))))
      await this.at(`publishing release ${tag}`, () =>
        this.d.host.createRelease(target.github, tag, notes, { stable: true }),
      );
    this.setWindow({ ...w, done: true });
    this.d.record?.({
      kind: "promoted",
      tag,
      from: w.tag,
      detail: `${w.tag} ran ${hours} hours healthy, so boros tagged it ${tag} (stable) on the same commit. Undo removes ${tag} while no newer release exists.`,
    });
    return { kind: "promoted", tag, from: w.tag };
  }

  /**
   * Undo a promotion (from the digest): the stable tag and its GitHub release are deleted, and the daily is not
   * promoted again. Refused once a newer release was cut from it.
   */
  async demote(tag: string): Promise<string> {
    const target = this.d.target();
    if (!target) throw new Error("boros's own project is not registered");
    const version = parseTag(tag);
    if (!version || !isStable(version)) throw new Error(`${tag} is not a stable release`);
    const { deleteRelease, deleteTag } = this.d.host;
    if (!deleteRelease || !deleteTag) throw new Error("this release host cannot delete releases");
    const git = new Git(target.path);
    await git.run("fetch", "origin", "--tags", "--prune", "--prune-tags");
    const newest = latestTag((await git.run("tag", "--list", "v*")).split("\n"));
    if (newest && compareVersions(newest.version, version) > 0)
      throw new Error(`${newest.tag} was released after ${tag}: the promotion can no longer be undone`);
    await deleteRelease.call(this.d.host, target.github, tag);
    await deleteTag.call(this.d.host, target.github, tag);
    await git.tryRun("tag", "-d", tag);
    const w = this.window();
    if (w) this.setWindow({ ...w, done: true });
    return `${tag} removed: the daily it promoted stays a daily, and is not promoted again`;
  }

  /**
   * Whether main is still at the commit the release was computed from: a card merged meanwhile would be in the tagged
   * commit without being in its changelog or version, and the next release's range would skip it.
   */
  private async mainUnmoved(target: ReleaseTarget, p: Pending): Promise<boolean> {
    if (!p.base || !p.baseBranch) return false;
    const git = new Git(target.path);
    const branch = p.baseBranch;
    await this.at("fetching main", () => git.run("fetch", "origin", branch));
    return (await this.at("reading main", () => git.run("rev-parse", `origin/${branch}`))) === p.base;
  }

  /** main moved under the release pull request: it is closed, and the release prepared again from the new main. */
  private async supersede(target: ReleaseTarget, p: Pending): Promise<ReleaseOutcome> {
    await this.at(`closing release pull request #${p.pr}`, () =>
      this.d.host.closePullRequest(
        target.github,
        p.pr,
        `### boros did not release ${p.tag} from this pull request\n\nmain moved while its CI ran: boros prepares the release again from the new main, so every merged change is in its changelog and version.`,
      ),
    ).catch((e: unknown) => this.closeFailed(e, p));
    this.d.kvSet(KEY_PENDING, "");
    return { kind: "superseded", tag: p.tag };
  }

  /** A pull request that could not be closed is reported; an abandoned run stops there. */
  private closeFailed(e: unknown, p: Pending): void {
    if (e instanceof StepTimeout) throw e;
    this.d.problem(e, `closing release pull request #${p.pr}`);
  }

  private async waitForChecks(repo: string, ref: string): Promise<CheckState | "timeout"> {
    const deadline = this.d.now().getTime() + (this.d.checksTimeoutMs ?? CHECKS_TIMEOUT_MS);
    for (;;) {
      const state = await this.at(`reading CI of ${ref}`, () => this.d.host.checks(repo, ref));
      // No check yet: CI has not registered the pull request's runs.
      if (state !== "pending" && state !== "none") return state;
      if (this.d.now().getTime() >= deadline) return "timeout";
      await new Promise((resolve) => setTimeout(resolve, this.d.checksPollMs ?? CHECKS_POLL_MS));
    }
  }

  /** The release is given up for now: its pull request closed, the user told why; it is retried later. */
  private async fail(
    target: ReleaseTarget,
    p: Pending,
    why: string,
    close: boolean,
  ): Promise<ReleaseOutcome> {
    if (close)
      await this.at(`closing release pull request #${p.pr}`, () =>
        this.d.host.closePullRequest(
          target.github,
          p.pr,
          `### boros did not release ${p.tag}\n\nThe release pull request ${why}. Nothing was tagged; boros tries again later.`,
        ),
      ).catch((e: unknown) => this.closeFailed(e, p));
    this.d.kvSet(KEY_PENDING, "");
    this.d.notify(
      "heart.problem",
      `Release ${p.tag} not cut`,
      `The release pull request ${why}. Nothing was tagged; boros tries again later.`,
      p.url,
    );
    return { kind: "failed", why };
  }
}

/** The newest stable release older than `before`, or null. */
function previousStable(tags: string[], before: Version): Version | null {
  return (
    latestTag(
      tags.filter((t) => {
        const v = parseTag(t);
        return v !== null && isStable(v) && compareVersions(v, before) < 0;
      }),
    )?.version ?? null
  );
}
