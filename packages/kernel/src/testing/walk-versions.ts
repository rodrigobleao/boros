import * as fc from "fast-check";
import type { PartOfBoros } from "../plan/part-of-boros.ts";
import type { CommitId, Plan } from "../plan/plan.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import type { StreamCommand } from "../state/commands.ts";
import { policy } from "./arbitraries.ts";
import { BRIEF, GATE, policyUnderCommit, RULE } from "./naming-parts.ts";
import { planned, resumeForNewVersion } from "./telling.ts";
import { apply, commitNumber, FINDING, lastState, type Turn, walkFrom } from "./walk.ts";

export type StartOfBoros = {
  readonly commit: CommitId | undefined;
  readonly picks: readonly number[];
  readonly fails: "runs" | "reviews" | "neither";
  readonly blamed: PartOfBoros | undefined;
  readonly leavesStoppedStreamAlone: boolean;
};

export type TurnUnderCommit = Turn & { readonly commit: CommitId | undefined };

const COMMITS_OF_BOROS = [commitNumber(101), commitNumber(102)];

const policyOfFewTries: fc.Arbitrary<Policy> = policy.map((limits) =>
  PolicySchema.parse({
    ...limits,
    maxAttemptsPerStep: Math.min(2, limits.maxAttemptsPerStep),
    budget: { streamUsd: 100 },
    routes: { implement: limits.routes.implement, diagnose: limits.routes.diagnose },
    review: { fromTier: "T0", maxRounds: Math.min(2, limits.review.maxRounds) },
    replan: { times: 0 },
  }),
);

export const policyAcrossVersions: fc.Arbitrary<Policy> = fc.oneof(
  { weight: 4, arbitrary: policyOfFewTries },
  { weight: 1, arbitrary: policy },
);

export const startsOfBoros: fc.Arbitrary<StartOfBoros[]> = fc.array(
  fc.record({
    commit: fc.oneof(
      { weight: 9, arbitrary: fc.constantFrom(...COMMITS_OF_BOROS) },
      { weight: 1, arbitrary: fc.constant(undefined) },
    ),
    picks: fc.array(fc.nat(), { maxLength: 40, size: "max" }),
    fails: fc.constantFrom("runs", "runs", "reviews", "reviews", "neither"),
    blamed: fc.constantFrom(RULE, GATE, BRIEF, undefined),
    leavesStoppedStreamAlone: fc.constantFrom(true, true, true, false),
  }),
  { minLength: 1, maxLength: 12, size: "max" },
);

function failAsStartSays(command: StreamCommand, { fails, blamed }: StartOfBoros): StreamCommand {
  const named = blamed === undefined ? {} : { partOfBoros: blamed };
  if (fails === "runs" && command.type === "ReportRun" && command.outcome.kind === "succeeded") {
    return { ...command, outcome: { kind: "failed", why: "the rules refuse it", ...named } };
  }
  if (fails === "runs" && command.type === "ReportAnalysis" && command.outcome.kind !== "stop") {
    return { ...command, outcome: { kind: "stop", why: "The rules refuse every try." } };
  }
  if (fails === "reviews" && command.type === "ReportReview" && command.outcome.kind === "approved") {
    return { ...command, outcome: { kind: "rejected", findings: [{ ...FINDING, ...named }] } };
  }
  return command;
}

function turnsUntilStop(turns: readonly Turn[]): readonly Turn[] {
  const stop = turns.findIndex(({ events }) => events.some(({ type }) => type === "StreamParked"));
  return stop < 0 ? turns : turns.slice(0, stop + 1);
}

export function walkAcrossVersions(
  steps: Plan,
  limits: Policy,
  starts: readonly StartOfBoros[],
): TurnUnderCommit[] {
  const turns: TurnUnderCommit[] = [];
  for (const startOfBoros of starts) {
    const { commit, picks, leavesStoppedStreamAlone } = startOfBoros;
    const held = policyUnderCommit(limits, commit);
    const before = turns.length === 0 ? planned(limits, steps) : lastState(turns);
    const takenUp = apply(before, resumeForNewVersion, held);
    const told = (command: StreamCommand) => failAsStartSays(command, startOfBoros);
    const walked = walkFrom(takenUp.after, steps, held, picks, true, told);
    const kept = leavesStoppedStreamAlone ? turnsUntilStop(walked) : walked;
    turns.push(...[takenUp, ...kept].map((turn) => ({ ...turn, commit })));
  }
  return turns;
}

export function isTakenUpForNewVersion({ events }: Turn): boolean {
  return events.some((event) => event.type === "StreamResumed" && event.newVersion !== undefined);
}
