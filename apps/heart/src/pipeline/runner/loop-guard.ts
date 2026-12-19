import { createHash } from "node:crypto";
import type { Card, Project } from "@boros/shared";
import { z } from "zod";
import type { Db } from "../../db/database";
import { Git } from "../../git";
import { type HealInput, type HealOutcome, RunnerCi } from "../ci-heal";
import type { CardRunner } from "../runner";
import { RunnerApproval } from "./approval";

/**
 * A card phase loop (boros#1425): phases that run again and again, such as merge and CI, or fix and review. A round
 * that starts with the same commit, the same CI run and the same review result as the round before made no progress.
 */
export interface PhaseLoop {
  /** What the board calls it: `merge and CI`, `fix and review`. */
  name: string;
  /** The card phases of one round, in order. */
  phases: readonly string[];
}

export const MERGE_LOOP: PhaseLoop = { name: "merge and CI", phases: ["merge", "ci"] };
export const REVIEW_LOOP: PhaseLoop = { name: "fix and review", phases: ["review", "fix"] };

/** What a round starts from: a change of any part is progress, and resets the loop. Null: not known to this loop. */
export const LoopState = z.object({
  commit: z.string().nullable(),
  ci: z.string().nullable(),
  review: z.string().nullable(),
});
export type LoopState = z.infer<typeof LoopState>;

/**
 * A card's loop, kept in kv so a restart goes on counting and the board can say what the card waits for. `rounds`:
 * the rounds run since the state last changed; `nextAt`: when the next round may start, while it waits; `blocked`: the
 * loop reached its limit and stopped the card.
 */
export const LoopRecord = z.object({
  loop: z.string(),
  phases: z.array(z.string()),
  state: LoopState,
  rounds: z.number().int().min(1),
  limit: z.number().int().min(1),
  since: z.string(),
  nextAt: z.string().optional(),
  blocked: z.boolean().optional(),
});
export type LoopRecord = z.infer<typeof LoopRecord>;

/** The `pipeline` settings a loop reads (boros#1425). */
export interface LoopSettings {
  /** Minutes before each repeated round; past the end the last one repeats. */
  loopBackoff: readonly number[];
  /** Rounds with no state change before the next one blocks the card. */
  loopLimit: number;
}

/** The loop settings when the settings cannot be read: the defaults of brain/defaults.d/pipeline.yaml. */
export const DEFAULT_LOOP_SETTINGS: LoopSettings = { loopBackoff: [1, 2, 4, 8], loopLimit: 6 };

export const loopKey = (project: string, card: string): string => `phase-loop:${project}/${card}`;

/** The card's loop, or null when it has none (or the record cannot be read). */
export function loopOf(db: Pick<Db, "kvGet">, project: string, card: string): LoopRecord | null {
  const raw = db.kvGet(loopKey(project, card));
  if (!raw) return null;
  try {
    const parsed = LoopRecord.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    // Written by the heart: unreadable only if corrupted, and then the loop counts from its next round.
    return null;
  }
}

export function forgetLoop(db: Pick<Db, "run">, project: string, card: string): void {
  db.run("DELETE FROM kv WHERE key = ?", loopKey(project, card));
}

/** What the next round of a loop does: start now, wait first, or block the card. */
export type LoopStep =
  | { kind: "go"; record: LoopRecord }
  | { kind: "wait"; ms: number; record: LoopRecord }
  | { kind: "block"; record: LoopRecord };

function sameState(a: LoopState, b: LoopState): boolean {
  return a.commit === b.commit && a.ci === b.ci && a.review === b.review;
}

/**
 * The next round of `loop` starting from `state`, given the card's record. A new loop, a changed state, or a record a
 * blocked run left starts counting again. The n-th round with no state change waits `loopBackoff[n - 2]` minutes (the
 * last entry past the end); once `loopLimit` rounds ran with no state change, the next one blocks.
 */
export function nextLoopStep(
  before: LoopRecord | null,
  loop: PhaseLoop,
  state: LoopState,
  settings: LoopSettings,
  now: Date,
): LoopStep {
  const limit = settings.loopLimit;
  const fresh: LoopRecord = {
    loop: loop.name,
    phases: [...loop.phases],
    state,
    rounds: 1,
    limit,
    since: now.toISOString(),
  };
  if (!before || before.blocked || before.loop !== loop.name || !sameState(before.state, state))
    return { kind: "go", record: fresh };
  const { nextAt: _, ...kept } = before;
  if (before.rounds >= limit) return { kind: "block", record: { ...kept, limit, blocked: true } };
  const backoff = settings.loopBackoff.length > 0 ? settings.loopBackoff : DEFAULT_LOOP_SETTINGS.loopBackoff;
  const minutes = backoff[Math.min(before.rounds - 1, backoff.length - 1)] ?? 1;
  const ms = Math.round(minutes * 60_000);
  return {
    kind: "wait",
    ms,
    record: { ...kept, rounds: before.rounds + 1, limit, nextAt: new Date(now.getTime() + ms).toISOString() },
  };
}

/** `merge, ci` */
function phasesText(r: Pick<LoopRecord, "phases">): string {
  return r.phases.join(", ");
}

/** What the board says of a card waiting before the next round of its loop. */
export function loopWaitText(r: Pick<LoopRecord, "loop" | "phases" | "rounds" | "limit" | "nextAt">): string {
  const at = r.nextAt ? `${r.nextAt.slice(11, 16)} UTC` : "soon";
  return `The ${r.loop} loop (${phasesText(r)}) repeats with no new commit, CI run or review result: round ${r.rounds} of ${r.limit}, next try at ${at}`;
}

/** Why a card whose loop reached its limit is blocked (cause no_progress_loop). */
export function loopBlockedText(r: Pick<LoopRecord, "loop" | "phases" | "rounds">): string {
  return `The ${r.loop} loop (${phasesText(r)}) ran ${r.rounds} rounds with no new commit, no new CI run and no new review result, so boros stopped it instead of opening another round.`;
}

/** A review result as loop state: the same findings, in any order, are the same result. */
export function reviewState(findings: readonly string[]): string {
  return createHash("sha256")
    .update([...findings].sort().join("\n"))
    .digest("hex")
    .slice(0, 16);
}

/**
 * Rounds of a card's phase loops that make no progress wait, then block (boros#1425): a card whose merge stays red
 * on the same CI run, or whose review returns the same findings on the same commit, no longer opens a round every few
 * seconds.
 */
export class RunnerLoopGuard {
  /** The commit at the head of a worktree, or null when git cannot tell. */
  async headOf(this: CardRunner, worktree: string): Promise<string | null> {
    const r = await new Git(worktree).tryRun("rev-parse", "HEAD");
    return r.ok ? r.out.trim() : null;
  }

  /** The card's latest recorded CI run, or null before any. */
  latestCiRun(this: CardRunner, project: Project, card: Card): string | null {
    const runs = this.ci.runs(project.slug, card.id);
    const last = runs.at(-1);
    return last ? `${runs.length}:${last.runId}:${last.conclusion}` : null;
  }

  /**
   * Gate the next round of `loop`: wait the backoff when it repeats with no state change (no session or turn starts
   * meanwhile; a cancel ends the wait), or, once the loop reached its limit, return why the card blocks with cause
   * no_progress_loop. Null when the round may start.
   */
  async loopGate(
    this: CardRunner,
    project: Project,
    card: Card,
    loop: PhaseLoop,
    state: LoopState,
  ): Promise<string | null> {
    const settings = this.d.settings?.get()?.pipeline ?? DEFAULT_LOOP_SETTINGS;
    // The first round of a run (a new run, a run resumed after a restart or once back online) starts counting again:
    // only rounds of the same run follow each other with nothing in between.
    const run = this.active.get(`${project.slug}/${card.id}`);
    const first = run !== undefined && !this.loopRuns.has(run);
    if (run) this.loopRuns.add(run);
    const before = first ? null : loopOf(this.d.db, project.slug, card.id);
    const step = nextLoopStep(before, loop, state, settings, this.clock());
    this.d.db.kvSet(loopKey(project.slug, card.id), JSON.stringify(step.record));
    if (step.kind === "go") return null;
    if (step.kind === "block") return loopBlockedText(step.record);
    const until = Date.now() + step.ms;
    const slice = this.d.tickMs?.() ?? 5_000;
    while (!this.cancelledWhy(project, card)) {
      const left = until - Date.now();
      if (left <= 0) break;
      await new Promise((r) => setTimeout(r, Math.min(left, slice)));
    }
    // The round starts: the board no longer shows a wait.
    const { nextAt: _, ...started } = step.record;
    this.d.db.kvSet(loopKey(project.slug, card.id), JSON.stringify(started));
    return null;
  }

  /**
   * One merge round (HEART-29), gated by the card's merge and CI loop: a round that starts on the same commit and the
   * same CI run as the one before waits its backoff first, and past `pipeline.loopLimit` rounds the card blocks with
   * cause no_progress_loop instead. A merge forgets the loop.
   */
  async loopedMergeHealing(this: CardRunner, m: HealInput): Promise<HealOutcome> {
    const state = {
      commit: await this.headOf(m.worktree),
      ci: this.latestCiRun(m.project, m.card),
      review: null,
    };
    const blocked = await this.loopGate(m.project, m.card, MERGE_LOOP, state);
    if (blocked !== null)
      return {
        kind: "ended",
        outcome: await this.stop(m.project, m.card, m.fang, m.worktree, blocked, "no_progress_loop"),
      };
    const healed = await RunnerCi.prototype.mergeHealing.call(this, m);
    if (healed.kind === "merged") forgetLoop(this.d.db, m.project.slug, m.card.id);
    return healed;
  }

  /**
   * Wait for a red main to be green (FIX-110). A main that was red, so that the wait did not end at once, changed under
   * the card when it turned green: its loops start counting again. One that reads green at once changed nothing.
   */
  async loopedWaitForMain(this: CardRunner, project: Project, card: Card): Promise<boolean> {
    const health = this.d.mainHealth;
    const waits = health
      ? await Promise.race([
          health.green(project, card).then(() => false),
          new Promise<boolean>((r) => setImmediate(() => r(true))),
        ])
      : false;
    const green = await RunnerApproval.prototype.waitForMain.call(this, project, card);
    if (waits) forgetLoop(this.d.db, project.slug, card.id);
    return green;
  }
}
