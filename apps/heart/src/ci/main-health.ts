import { z } from "zod";
import type { CheckState } from "../core/backend";
import type { Db } from "../db/database";

/**
 * Main's health, per repository (FIX-110). A red default branch stops the line: no new card starts, a critical fix
 * runs first, and no card is blamed for CI that main broke. Before that, a failure is suspected only: its failed jobs
 * run again, and one that passes then is a flaky test, not a red main.
 */

/** How long a re-run of main's failed jobs may take to show up before the failure counts as confirmed. */
export const RERUN_GRACE_MS = 15 * 60_000;

/** The wait after main's first infrastructure re-run; each later wait doubles it (boros#1449). */
export const INFRA_RERUN_WAIT_MS = 5 * 60_000;

/** How long after its `reruns`-th infrastructure re-run main's failed jobs may run again: a wait that grows. */
export function infraRerunWait(reruns: number): number {
  return reruns <= 0 ? 0 : INFRA_RERUN_WAIT_MS * 2 ** (reruns - 1);
}

/** The reason every new card is held while main's CI infrastructure keeps failing (boros#1449). */
export const MAIN_INFRA_HOLD = "CI infrastructure failing on main";

/** What main's failure said when it was first seen: safe to post and to give an agent (see ci-log). */
const Failure = z.object({ summary: z.string(), details: z.string() });
export type MainFailure = z.infer<typeof Failure>;

const Revert = z.object({
  /** The merge reverted: the first commit since the last green main whose CI failed. */
  culprit: z.string(),
  subject: z.string(),
  branch: z.string().nullable(),
  pr: z.number().int().nullable(),
  /**
   * `approving`: its CI passed and it waits for the user's approval (Face ID) before it merges. `failed`: the revert
   * could not be made or its CI failed; the user was told why on the fix card.
   */
  state: z.enum(["opening", "checking", "approving", "merged", "failed"]),
  why: z.string().nullable(),
});
export type Revert = z.infer<typeof Revert>;

const Green = z.object({ phase: z.literal("green"), sha: z.string().nullable() });
const Rerun = z.object({
  phase: z.literal("rerun"),
  sha: z.string(),
  lastGreen: z.string().nullable(),
  /** When main was first seen failing. */
  since: z.string(),
  rerunAt: z.string(),
  /** The re-run showed up (CI was pending again): its result is the re-run's. */
  sawPending: z.boolean(),
  failure: Failure,
});
const Red = z.object({
  phase: z.literal("red"),
  /** Main's head when the incident opened, and the newest head seen red since. */
  sha: z.string(),
  head: z.string(),
  lastGreen: z.string().nullable(),
  since: z.string(),
  openedAt: z.string(),
  failure: Failure,
  /** The critical fix filed for the incident, once filed. */
  fixCard: z.string().nullable(),
  revert: Revert.nullable(),
  /** The user was told (main.red), once per incident. */
  notified: z.boolean(),
});
/**
 * Main's CI failed for infrastructure reasons only (boros#1421's classification, boros#1449): its failed jobs run again,
 * at most `ci.infraReruns` times with a growing wait, and no incident opens nor any card is held. Once the re-runs are
 * spent and main still fails, every new card is held (`exhausted`) until main's CI passes; no fix card is filed, since
 * no code change can fix it.
 */
const Infra = z.object({
  phase: z.literal("infra"),
  sha: z.string(),
  lastGreen: z.string().nullable(),
  since: z.string(),
  /** Re-runs asked for on this commit, and when the last one was. */
  reruns: z.number().int().min(0),
  rerunAt: z.string(),
  exhausted: z.boolean(),
  /** What the classifier said of the failure. */
  detail: z.string(),
});
const State = z.discriminatedUnion("phase", [Green, Rerun, Red, Infra]);
export type MainState = z.infer<typeof State>;
export type RedState = z.infer<typeof Red>;
export type RerunState = z.infer<typeof Rerun>;
export type InfraState = z.infer<typeof Infra>;

/**
 * Whether main's state makes a card's failed CI main's doing (a project failure, suspected or confirmed). An
 * infrastructure failure on main never does: it says nothing about the card's code.
 */
export function mainBlamed(state: MainState): boolean {
  return state.phase === "rerun" || state.phase === "red";
}

/** What one reading of main's CI means. */
export type MainEvent =
  | { kind: "none" }
  /** A failure on a green main: re-run its failed jobs before calling main red (see rerunning). */
  | { kind: "suspect"; sha: string; lastGreen: string | null }
  /** The re-run failed again: the incident opens. */
  | { kind: "red"; state: RedState }
  /** The re-run passed: a flaky test, no incident. */
  | { kind: "flaky"; state: RerunState }
  /** Main is green; `closed` is the incident it ends, if one was open. */
  | { kind: "green"; closed: RedState | null }
  /** An infrastructure failure: run main's failed jobs again now (see infraRerunning). */
  | { kind: "infra_rerun"; state: InfraState }
  /** An infrastructure failure whose re-runs are spent: new cards are held until main's CI passes. */
  | { kind: "infra_exhausted"; state: InfraState };

const key = (project: string, repo: string) => `main-health:${project}/${repo}`;

/** Main's health of every watched repository, kept in the database so an incident survives a restart. */
export class MainHealthStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get(project: string, repo: string): MainState {
    const raw = this.db.kvGet(key(project, repo));
    if (!raw) return { phase: "green", sha: null };
    try {
      const parsed = State.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
    } catch {
      // Not JSON: written by the heart, so it never happens; read as green, the next reading corrects it.
    }
    return { phase: "green", sha: null };
  }

  set(project: string, repo: string, state: MainState): void {
    this.db.kvSet(key(project, repo), JSON.stringify(state));
  }

  /** The open incident of a repository, or null. */
  incident(project: string, repo: string): RedState | null {
    const s = this.get(project, repo);
    return s.phase === "red" ? s : null;
  }

  /** Every open incident, with its project and repository. */
  incidents(): Array<{ project: string; repo: string; state: RedState }> {
    return this.db
      .all<{ key: string; value: string }>("SELECT key, value FROM kv WHERE key LIKE 'main-health:%'")
      .flatMap((r) => {
        const [project = "", repo = ""] = r.key.slice("main-health:".length).split("/");
        const s = this.get(project, repo);
        return s.phase === "red" ? [{ project, repo, state: s }] : [];
      });
  }

  /** Record one reading of CI on main's head commit `sha`, and say what it means. */
  observe(project: string, repo: string, sha: string, checks: CheckState): MainEvent {
    const prev = this.get(project, repo);
    const now = this.now();
    if (checks === "success") {
      this.set(project, repo, { phase: "green", sha });
      if (prev.phase === "red") return { kind: "green", closed: prev };
      if (prev.phase === "rerun" && prev.sha === sha) return { kind: "flaky", state: prev };
      return { kind: "green", closed: null };
    }
    if (checks === "pending") {
      if (prev.phase === "rerun" && prev.sha === sha && !prev.sawPending)
        this.set(project, repo, { ...prev, sawPending: true });
      return { kind: "none" };
    }
    if (checks !== "failure") return { kind: "none" };
    if (prev.phase === "red") {
      if (prev.head !== sha) this.set(project, repo, { ...prev, head: sha });
      return { kind: "none" };
    }
    if (prev.phase === "green") return { kind: "suspect", sha, lastGreen: prev.sha };
    // Main's infrastructure failure turned into the project's own: suspected like any failure on a green main.
    if (prev.phase === "infra") return { kind: "suspect", sha, lastGreen: prev.lastGreen };
    if (prev.sha !== sha) return { kind: "suspect", sha, lastGreen: prev.lastGreen };
    // The re-run's own result, or no re-run showed up in time.
    const settled = prev.sawPending || now.getTime() - Date.parse(prev.rerunAt) >= RERUN_GRACE_MS;
    if (!settled) return { kind: "none" };
    return { kind: "red", state: this.open(project, repo, prev) };
  }

  /**
   * Record a reading of CI on main's head `sha` that failed for infrastructure reasons only (boros#1449), and say
   * what to do: run the failed jobs again (at once the first time, then after a wait that doubles), or, once
   * `maxReruns` re-runs are spent, hold new cards. An open incident is never touched here (see observe).
   */
  observeInfra(project: string, repo: string, sha: string, detail: string, maxReruns: number): MainEvent {
    const prev = this.get(project, repo);
    const now = this.now();
    if (prev.phase === "infra" && prev.sha === sha) {
      if (prev.exhausted) return { kind: "none" };
      // The last re-run's result: wait for it to settle before the next one.
      if (now.getTime() - Date.parse(prev.rerunAt) < infraRerunWait(prev.reruns)) return { kind: "none" };
      if (prev.reruns >= maxReruns) return this.exhaust(project, repo, prev);
      return { kind: "infra_rerun", state: prev };
    }
    const state: InfraState = {
      phase: "infra",
      sha,
      lastGreen: prev.phase === "green" ? prev.sha : prev.lastGreen,
      since: prev.phase === "green" ? now.toISOString() : prev.since,
      reruns: 0,
      rerunAt: now.toISOString(),
      exhausted: false,
      detail,
    };
    this.set(project, repo, state);
    if (maxReruns <= 0) return this.exhaust(project, repo, state);
    return { kind: "infra_rerun", state };
  }

  /** Main's failed jobs ran again for an infrastructure failure: one re-run more, counted from now. */
  infraRerunning(project: string, repo: string, sha: string): void {
    const prev = this.get(project, repo);
    if (prev.phase !== "infra" || prev.sha !== sha) return;
    this.set(project, repo, { ...prev, reruns: prev.reruns + 1, rerunAt: this.now().toISOString() });
  }

  private exhaust(project: string, repo: string, state: InfraState): MainEvent {
    const exhausted: InfraState = { ...state, exhausted: true };
    this.set(project, repo, exhausted);
    return { kind: "infra_exhausted", state: exhausted };
  }

  /** The infrastructure hold of a repository's main (its re-runs spent, main still failing), or null. */
  infraHold(project: string, repo: string): InfraState | null {
    const s = this.get(project, repo);
    return s.phase === "infra" && s.exhausted ? s : null;
  }

  /** A suspected failure's failed jobs run again: main is red only if they fail again. */
  rerunning(
    project: string,
    repo: string,
    sha: string,
    lastGreen: string | null,
    failure: MainFailure,
  ): void {
    const prev = this.get(project, repo);
    const since = prev.phase === "rerun" || prev.phase === "infra" ? prev.since : this.now().toISOString();
    this.set(project, repo, {
      phase: "rerun",
      sha,
      lastGreen,
      since,
      rerunAt: this.now().toISOString(),
      sawPending: false,
      failure,
    });
  }

  /** Open the incident at once (the failed jobs cannot run again): main is red. */
  openNow(
    project: string,
    repo: string,
    sha: string,
    lastGreen: string | null,
    failure: MainFailure,
  ): RedState {
    const at = this.now().toISOString();
    return this.open(project, repo, {
      phase: "rerun",
      sha,
      lastGreen,
      since: at,
      rerunAt: at,
      sawPending: true,
      failure,
    });
  }

  private open(project: string, repo: string, from: RerunState): RedState {
    const red: RedState = {
      phase: "red",
      sha: from.sha,
      head: from.sha,
      lastGreen: from.lastGreen,
      since: from.since,
      openedAt: this.now().toISOString(),
      failure: from.failure,
      fixCard: null,
      revert: null,
      notified: false,
    };
    this.set(project, repo, red);
    return red;
  }

  /** Change the open incident of a repository; nothing when none is open. */
  update(project: string, repo: string, change: (s: RedState) => RedState): RedState | null {
    const s = this.incident(project, repo);
    if (!s) return null;
    const next = change(s);
    this.set(project, repo, next);
    return next;
  }
}
