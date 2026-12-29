import type { PartOfBoros } from "../plan/part-of-boros.ts";
import type { CommitId } from "../plan/plan.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import type { Held } from "../policy/request.ts";
import type { StreamState } from "../state/state.ts";
import { TEST_POLICY } from "./arbitraries.ts";
import { changed, passed, rejected, saidStop, sealed, told } from "./telling.ts";
import { FINDING } from "./walk-examples.ts";

export const RULE: PartOfBoros = {
  kind: "rule",
  name: "no-comment",
  paths: ["lint-rules/no-comment.grit"],
};
export const GATE: PartOfBoros = { kind: "gate", name: "rules", paths: [] };
export const BRIEF: PartOfBoros = {
  kind: "brief",
  name: "review",
  paths: ["packages/application/src/review-brief.ts"],
};

export const IN_THE_WORK = { kind: "work" };
export const inBoros = (part: PartOfBoros) => ({ kind: "boros", part });

const DIAGNOSER = { runtime: "claude", model: "large" };

export function policyOfOneTryWith(rest: object, routes: object = {}): Policy {
  return PolicySchema.parse({
    ...TEST_POLICY,
    maxAttemptsPerStep: 1,
    gates: { rerunsOnFailure: 0 },
    replan: { times: 0 },
    ...rest,
    routes: { ...TEST_POLICY.routes, ...routes },
  });
}

export const ONE_TRY = policyOfOneTryWith({});
export const TWO_TRIES = policyOfOneTryWith({ maxAttemptsPerStep: 2 });
export const ONE_ROUND = policyOfOneTryWith({ review: { maxRounds: 1 } });
export const TWO_ROUNDS = policyOfOneTryWith({ review: { maxRounds: 2 } });
export const THREE_ROUNDS = policyOfOneTryWith({ review: { maxRounds: 3 } });
export const DIAGNOSED = policyOfOneTryWith({}, { diagnose: DIAGNOSER });
export const DIAGNOSED_AND_RESCUED = policyOfOneTryWith({}, { diagnose: DIAGNOSER, rescue: DIAGNOSER });
export const REPLANNED = policyOfOneTryWith({ replan: { times: 1 } });

export function policyUnderCommit(limits: Policy, borosCommit: CommitId | undefined): Held {
  return { ...limits, startConditions: borosCommit === undefined ? {} : { borosCommit } };
}

export const toItsReview = [passed, sealed, changed()];

export function withPartNamed(report: { readonly outcome: object }, partOfBoros: PartOfBoros): object {
  return { ...report, outcome: { ...report.outcome, partOfBoros } };
}

export function withoutTurn<Report extends { readonly usage: object }>(report: Report) {
  return { ...report, usage: { ...report.usage, turns: 0 } };
}

export function rejectedNaming(...parts: readonly (PartOfBoros | undefined)[]): object {
  const findings = parts.map((partOfBoros) =>
    partOfBoros === undefined ? FINDING : { ...FINDING, partOfBoros },
  );
  return { ...rejected, outcome: { kind: "rejected", findings } };
}

export function causeOfParkAfter(limits: Policy, from: StreamState, ...reports: object[]) {
  const reached = told(limits, from, ...reports).after;
  const reportsUntilPark = reached.status === "analyzing" ? [...reports, saidStop] : reports;
  const { events, after } = told(limits, from, ...reportsUntilPark);
  const park = events.at(-1);
  if (park?.type !== "StreamParked" || after.status !== "parked") throw new Error(after.status);
  return park.causeLiesIn;
}
