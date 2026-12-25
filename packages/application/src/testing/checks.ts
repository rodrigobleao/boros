import { type CommitId, type GateOutcome, MAX_GATE_NAME_CHARS } from "@boros/kernel";
import { clipTo } from "../ask-runtime.ts";
import type { ProjectConfig } from "../project.ts";
import type { CommitStanding, RemoteChecks } from "../remote-checks.ts";

/**
 * A check that the remote ran on a commit, and how it ended: well, refusing the work and why, or
 * never. One that is not judged was ended by the forge before it said anything of the work, and
 * ends that way every time the forge runs it again.
 */
export type RanCheck =
  | { readonly kind: "ended-well"; readonly name: string }
  | { readonly kind: "refused"; readonly name: string; readonly why: string }
  | { readonly kind: "never-ends"; readonly name: string }
  | { readonly kind: "not-judged"; readonly name: string };

/** The error of a commit that nothing judged, in the words that the adapter starts it with. */
function notJudged(commit: CommitId, how: string): Error {
  return new Error(`The checks at the remote did not judge the commit ${commit}: ${how}`);
}

/** The name of a check as a gate: its start, with a mark, when it is longer than a gate name holds. */
function gateOf(check: RanCheck): string {
  return clipTo(check.name, MAX_GATE_NAME_CHARS);
}

const WEIGHT_OF_RUN_AS_THE_ADAPTER_READS_IT: Readonly<Record<RanCheck["kind"], number>> = {
  "ended-well": 1,
  "not-judged": 1,
  "never-ends": 2,
  refused: 3,
};

function answeringCheckOfEachName(checks: readonly RanCheck[]): RanCheck[] {
  const byName = new Map<string, RanCheck>();
  for (const check of checks) {
    const kept = byName.get(check.name);
    if (
      !kept ||
      WEIGHT_OF_RUN_AS_THE_ADAPTER_READS_IT[check.kind] >= WEIGHT_OF_RUN_AS_THE_ADAPTER_READS_IT[kept.kind]
    )
      byName.set(check.name, check);
  }
  // why: the adapter reads the checks in the order of their names, so the fake names the first by name too; held by "name the same check whichever order they are listed in, when several refused the work"
  return [...byName.values()].sort((one, other) => one.name.localeCompare(other.name));
}

/**
 * What the port promises of checks that ended as they did. A check that never ends is refused at
 * once: the double has no clock to wait on, and waiting longer would not end it. A check that was
 * not judged fails the question at once: the double has no forge to ask for another run.
 */
function outcomeOf(commit: CommitId, checks: readonly RanCheck[]): GateOutcome {
  if (checks.length === 0) throw notJudged(commit, "no check was started for it.");
  const named = answeringCheckOfEachName(checks);
  for (const check of named) {
    if (check.kind === "refused") {
      return {
        kind: "failed",
        gate: gateOf(check),
        detail: `The check ${check.name} refused the work:\n${check.why}`,
      };
    }
  }
  const endless = named.find((check) => check.kind === "never-ends");
  if (endless)
    return { kind: "failed", gate: gateOf(endless), detail: `The check ${endless.name} never ended.` };
  const dropped = named.find((check) => check.kind === "not-judged");
  if (dropped) throw notJudged(commit, `the check ${dropped.name} was ended before it judged the work.`);
  return { kind: "passed" };
}

function newestCheckOfEachName(checks: readonly RanCheck[]): RanCheck[] {
  const byName = new Map(checks.map((check) => [check.name, check]));
  return [...byName.values()].sort((one, other) => one.name.localeCompare(other.name));
}

function standingOfRanChecks(checks: readonly RanCheck[]): CommitStanding {
  const newest = newestCheckOfEachName(checks);
  if (newest.length === 0) return { kind: "none" };
  const refused = newest.find((check) => check.kind === "refused");
  if (refused) {
    const refusals = checks.filter((check) => check.kind === "refused" && check.name === refused.name);
    return { kind: "refused", check: gateOf(refused), runs: refusals.length };
  }
  return { kind: newest.every((check) => check.kind === "ended-well") ? "passed" : "unfinished" };
}

function standingAfterJudgement(outcome: GateOutcome): CommitStanding {
  return outcome.kind === "failed" ? { kind: "refused", check: outcome.gate, runs: 1 } : { kind: "passed" };
}

/** Checks at a remote that exist only in memory: they say what a test tells them to, and write down what they were asked. */
export class FakeChecks implements RemoteChecks {
  /** The commits that were judged, in order. */
  readonly judged: CommitId[] = [];
  /** What the checks say of each commit they were not told the checks of. They pass unless a test says otherwise. */
  onChecks: (commit: CommitId) => GateOutcome = () => ({ kind: "passed" });
  private readonly runs = new Map<CommitId, readonly RanCheck[]>();
  /** How many of the next questions are to be held, and the way to let each held one go. */
  private toHold = 0;
  private readonly held: (() => void)[] = [];
  private readonly standingOnceJudged = new Map<CommitId, CommitStanding>();

  /** The remote ran these checks on a commit, none at all when the list is empty. */
  ran(commit: CommitId, checks: readonly RanCheck[]): void {
    this.runs.set(commit, checks);
  }

  /**
   * The remote is slow about the next questions, this many: each is written down when it is asked,
   * and answered only once the test lets them go. The ones after them are answered at once.
   */
  holdNext(questions: number): void {
    this.toHold = questions;
  }

  /** Answers every question that is held, and holds none from here on. */
  letGo(): void {
    this.toHold = 0;
    for (const answer of this.held) answer();
  }

  async judge(_project: ProjectConfig, commit: CommitId): Promise<GateOutcome> {
    this.judged.push(commit);
    if (this.toHold > 0) {
      this.toHold -= 1;
      await new Promise<void>((answer) => this.held.push(answer));
    }
    const checks = this.runs.get(commit);
    if (checks !== undefined) return outcomeOf(commit, checks);
    this.standingOnceJudged.set(commit, { kind: "unfinished" });
    const outcome = this.onChecks(commit);
    this.standingOnceJudged.set(commit, standingAfterJudgement(outcome));
    return outcome;
  }

  async standing(_project: ProjectConfig, commit: CommitId): Promise<CommitStanding> {
    const checks = this.runs.get(commit);
    if (checks !== undefined) return standingOfRanChecks(checks);
    return this.standingOnceJudged.get(commit) ?? { kind: "none" };
  }
}
