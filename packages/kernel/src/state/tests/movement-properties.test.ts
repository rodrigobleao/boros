import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Plan } from "../../plan/plan.ts";
import type { Policy } from "../../policy/policy.ts";
import { choices, plan, policy } from "../../testing/arbitraries.ts";
import { hasOrderedRunEnded } from "../../testing/order-to-go-on.ts";
import { effectsOfTurn } from "../../testing/telling.ts";
import { FINDING, type Turn, walk } from "../../testing/walk.ts";
import type { StreamCommand } from "../commands.ts";
import type { StreamEvent } from "../events.ts";
import type { Moved } from "../movement.ts";

const SAME_WALKS_EVERY_TIME = { numRuns: 1_500, seed: 1 };
const PATHS_FOUND_BY_TURNS = [["src/a.ts"], ["src/b.ts"], ["src/a.ts", "src/b.ts"], []];

const policyWithRoomToRepair = policy.map(
  (limits): Policy => ({
    ...limits,
    maxAttemptsPerStep: 4,
    budget: { ...limits.budget, streamUsd: 500 },
    review: { ...limits.review, fromTier: "T0", maxRounds: 4 },
    gates: { ...limits.gates, rerunsOnFailure: 0 },
  }),
);

function findByTurnsWhereReviewApproves(command: StreamCommand): StreamCommand {
  if (command.type !== "ReportReview" || command.outcome.kind !== "approved") return command;
  const paths = PATHS_FOUND_BY_TURNS[command.ask % PATHS_FOUND_BY_TURNS.length] ?? [];
  if (paths.length === 0) return command;
  return {
    ...command,
    outcome: { kind: "rejected", findings: paths.map((path) => ({ ...FINDING, path })) },
  };
}

const ANSWERS_PAST_FORECAST: ReadonlySet<StreamEvent["type"]> = new Set([
  "StreamPlanned",
  "AnalystSaidGoOn",
  "AnalystSaidReplan",
  "AnalystSaidEnd",
]);
const ANSWERS_OF_ANY_ANALYST: ReadonlySet<StreamEvent["type"]> = new Set([
  ...ANSWERS_PAST_FORECAST,
  "AnalystSaidGoOnAtLadderEnd",
  "AnalystSaidStopAtLadderEnd",
]);

type Named = { readonly at: number; readonly name: string };

function stepsSealedForTheFirstTime(log: readonly StreamEvent[]): Named[] {
  let steps: Plan = [];
  const sealedOfPlan = new Set<number>();
  return log.flatMap((event, place) => {
    if (event.type === "StreamPlanned") steps = event.plan;
    if (event.type === "StreamReplanned") {
      steps = [...steps.slice(0, event.step), ...event.steps];
      for (const step of [...sealedOfPlan]) if (step >= event.step) sealedOfPlan.delete(step);
    }
    if (event.type !== "StepSealed" || sealedOfPlan.has(event.step)) return [];
    sealedOfPlan.add(event.step);
    return [{ at: place, name: `${event.step} ${steps[event.step]?.title}` }];
  });
}

function pathsClosedByLastReview(log: readonly StreamEvent[]): Named[] {
  const closedAt = new Map<string, number | undefined>();
  log.forEach((event, place) => {
    if (event.type !== "ReviewPassed" && event.type !== "ReviewRejected") return;
    const named = new Set(event.type === "ReviewPassed" ? [] : event.findings.map(({ path }) => path));
    for (const [path, closed] of closedAt) {
      if (!named.has(path)) closedAt.set(path, closed ?? place);
    }
    for (const path of named) closedAt.set(path, undefined);
  });
  return [...closedAt].flatMap(([name, at]) => (at === undefined ? [] : [{ at, name }]));
}

type Round = "machine" | "remote" | "entry";
type LastWord = { readonly round: Round; readonly passedAt: number | undefined };

function roundsSettledBy(event: StreamEvent, part: Round): readonly Round[] {
  if (event.type === "ChecksAwaited") return ["machine"];
  if (event.type !== "GatesPassed") return [];
  if (event.purpose === "entry") return ["entry"];
  return part === "remote" ? ["machine", "remote"] : ["machine"];
}

function partAskedAfter(event: StreamEvent, part: Round): Round {
  if (event.type === "ChecksAwaited" || event.type === "OwedRoundAwaited") return "remote";
  if (event.type === "RunSucceeded" || event.type === "StreamRebased") return "machine";
  if (event.type !== "GatesAskedAgain") return part;
  return event.purpose === "change" ? "remote" : "machine";
}

function roundThatOwesPass(purpose: string, part: Round, standing: LastWord | undefined): Round {
  const isOwedToEntry = standing?.round === "entry" && standing.passedAt === undefined;
  return purpose === "entry" || isOwedToEntry ? "entry" : part;
}

function gatesThatRefusedAndLastPassed(log: readonly StreamEvent[]): Named[] {
  const last = new Map<string, LastWord>();
  let part: Round = "machine";
  log.forEach((event, place) => {
    if (event.type === "GatesFailed") {
      const round = roundThatOwesPass(event.purpose, part, last.get(event.gate));
      last.set(event.gate, { round, passedAt: undefined });
    }
    const settling = roundsSettledBy(event, part);
    const settled = [...last].filter(([, { round }]) => settling.includes(round));
    for (const [gate, word] of settled) last.set(gate, { ...word, passedAt: word.passedAt ?? place });
    part = partAskedAfter(event, part);
  });
  return [...last].flatMap(([name, { passedAt }]) =>
    passedAt === undefined ? [] : [{ at: passedAt, name }],
  );
}

function isAnswerAtLadderEnd(log: readonly StreamEvent[], place: number): boolean {
  const question = log.slice(0, place).findLast(({ type }) => type.startsWith("AnalystAsked"));
  return question?.type === "AnalystAskedAtLadderEnd";
}

function placeOfLastAnswerTaken(log: readonly StreamEvent[], answersTaken = ANSWERS_PAST_FORECAST): number {
  return log.findLastIndex(({ type }, place) => {
    const isOfOtherAccount = answersTaken === ANSWERS_PAST_FORECAST && isAnswerAtLadderEnd(log, place);
    return answersTaken.has(type) && !(type === "AnalystSaidReplan" && isOfOtherAccount);
  });
}

function namesMovedInLog(log: readonly StreamEvent[], answersTaken = ANSWERS_PAST_FORECAST) {
  const since = placeOfLastAnswerTaken(log, answersTaken);
  const after = (all: readonly Named[]) => all.filter(({ at }) => at > since).map(({ name }) => name);
  return {
    steps: after(stepsSealedForTheFirstTime(log)).sort(),
    paths: after(pathsClosedByLastReview(log)).sort(),
    checks: after(gatesThatRefusedAndLastPassed(log)).sort(),
  };
}

function namesToldIn(moved: Moved | undefined) {
  if (moved === undefined) throw new Error("An analyst was not told what moved.");
  const { steps, findings, checks } = moved;
  return {
    steps: steps.map(({ step, title }) => `${step} ${title}`).sort(),
    paths: [...new Set(findings.map(({ path }) => path))].sort(),
    checks: [...checks].sort(),
  };
}

function* turnsWithTheLogBefore(turns: readonly Turn[]) {
  const log: StreamEvent[] = [];
  for (const turn of turns) {
    yield { turn, log };
    log.push(...turn.events);
  }
}

const startOfWalk = fc.tuple(plan, fc.oneof(policy, policyWithRoomToRepair), choices);

const drawnWalks = (await fc.sample(startOfWalk, SAME_WALKS_EVERY_TIME)).map(([steps, limits, picks]) =>
  walk(steps, limits, picks, true, findByTurnsWhereReviewApproves),
);

function* asksOfAnalyst(turns: readonly Turn[]) {
  for (const { turn, log } of turnsWithTheLogBefore(turns)) {
    for (const effect of effectsOfTurn(turn)) {
      if (effect.kind === "AnalyzeSpending") yield { moved: effect.moved, log: [...log, ...turn.events] };
    }
  }
}

function* answersToGoOn(turns: readonly Turn[]) {
  for (const { turn, log } of turnsWithTheLogBefore(turns)) {
    const { before, command, events } = turn;
    const [first] = events;
    if (before.status !== "analyzing" || command.type !== "ReportAnalysis" || first === undefined) continue;
    const { outcome, usage } = command;
    if (outcome.kind !== "go_on" || before.question !== "past_forecast") continue;
    yield {
      became: first.type,
      hasMoved: !isNothing(namesMovedInLog(log)),
      isAfterOrderedRun: hasOrderedRunEnded(log.slice(placeOfLastAnswerTaken(log) + 1)),
      isForecastHighEnough: outcome.forecastMicroUsd > before.spentMicroUsd + usage.costMicroUsd,
      left: before.allSealed ? "every step sealed" : "a step left",
    };
  }
}

type AnswerToGoOn = ReturnType<typeof answersToGoOn> extends Iterable<infer Answer> ? Answer : never;

function tellWhyTakenOrRefused(answer: AnswerToGoOn): string {
  const { hasMoved, isAfterOrderedRun, isForecastHighEnough, left } = answer;
  if (!isForecastHighEnough) {
    return isAfterOrderedRun ? "refused for its forecast, after an ordered run" : "refused for its forecast";
  }
  if (hasMoved) return "taken as something moved";
  return isAfterOrderedRun ? `taken after an ordered run, ${left}` : "refused as nothing moved";
}

const WALKS_READ_AT_EVERY_TURN = 300;

function* accountsAtEveryTurn(turns: readonly Turn[]) {
  for (const { turn, log } of turnsWithTheLogBefore(turns)) {
    if ("movement" in turn.after) yield { ...turn.after.movement, log: [...log, ...turn.events] };
  }
}

const isNothing = (names: ReturnType<typeof namesMovedInLog>) => Object.values(names).flat().length === 0;

function kindsNamedIn(names: ReturnType<typeof namesMovedInLog>): string[] {
  const kinds = Object.entries(names).flatMap(([kind, named]) => (named.length > 0 ? [kind] : []));
  return kinds.length === 0 ? ["nothing"] : kinds;
}

describe("what moved, whatever a stream is told and in whatever order", () => {
  it("is what its log says of its steps, its findings and its checks since the last answer that was taken", () => {
    const seen = new Set<string>();
    for (const turns of drawnWalks) {
      for (const { moved, log } of asksOfAnalyst(turns)) {
        const expected = namesMovedInLog(log);
        expect(namesToldIn(moved)).toEqual(expected);
        for (const kind of kindsNamedIn(expected)) seen.add(kind);
      }
    }
    expect([...seen].sort()).toEqual(["checks", "nothing", "paths", "steps"]);
  });

  it("is at every turn what its log says, in the account of the forecast and in the one since any analyst", () => {
    const seen = new Set<string>();
    let accountsApart = 0;
    for (const turns of drawnWalks.slice(0, WALKS_READ_AT_EVERY_TURN)) {
      for (const { moved, movedSinceAnyAnalyst, log } of accountsAtEveryTurn(turns)) {
        const expected = namesMovedInLog(log);
        expect(Object.keys(moved).sort()).toEqual(["checks", "findings", "steps"]);
        expect(namesToldIn(moved)).toEqual(expected);
        const sinceAnyAnalyst = namesMovedInLog(log, ANSWERS_OF_ANY_ANALYST);
        expect(namesToldIn(movedSinceAnyAnalyst)).toEqual(sinceAnyAnalyst);
        for (const kind of kindsNamedIn(expected)) seen.add(kind);
        if (JSON.stringify(sinceAnyAnalyst) !== JSON.stringify(expected)) accountsApart += 1;
      }
    }
    expect([...seen].sort()).toEqual(["checks", "nothing", "paths", "steps"]);
    expect(accountsApart).toBeGreaterThan(0);
  });

  it("lets a go on past the forecast be taken, with a forecast above what was spent, exactly when something moved or the question is the first one after a run that the owner ordered", () => {
    const seen = new Set<string>();
    for (const answer of drawnWalks.flatMap((turns) => [...answersToGoOn(turns)])) {
      const why = tellWhyTakenOrRefused(answer);
      expect(answer.became).toBe(why.startsWith("taken") ? "AnalystSaidGoOn" : "AnalystFailed");
      seen.add(why);
    }
    expect([...seen].sort()).toEqual([
      "refused as nothing moved",
      "refused for its forecast",
      "refused for its forecast, after an ordered run",
      "taken after an ordered run, a step left",
      "taken after an ordered run, every step sealed",
      "taken as something moved",
    ]);
  });
});
