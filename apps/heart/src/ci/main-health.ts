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
const State = z.discriminatedUnion("phase", [Green, Rerun, Red]);
export type MainState = z.infer<typeof State>;
export type RedState = z.infer<typeof Red>;
export type RerunState = z.infer<typeof Rerun>;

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
  | { kind: "green"; closed: RedState | null };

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
    if (prev.sha !== sha) return { kind: "suspect", sha, lastGreen: prev.lastGreen };
    // The re-run's own result, or no re-run showed up in time.
    const settled = prev.sawPending || now.getTime() - Date.parse(prev.rerunAt) >= RERUN_GRACE_MS;
    if (!settled) return { kind: "none" };
    return { kind: "red", state: this.open(project, repo, prev) };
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
    const since = prev.phase === "rerun" ? prev.since : this.now().toISOString();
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
