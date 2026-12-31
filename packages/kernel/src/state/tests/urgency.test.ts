import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decide } from "../../decide/decide.ts";
import { evolve } from "../../evolve/evolve.ts";
import { ParkReasonSchema } from "../../plan/plan.ts";
import { PolicySchema } from "../../policy/policy.ts";
import { isOpen } from "../../scheduling/open.ts";
import { revisitsSinceProgress } from "../../scheduling/revisit.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import { actor, plan, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { leaveOutUrgency } from "../../testing/asked-by-nothing.ts";
import { parkedFor, UNREADABLE } from "../../testing/named-streams.ts";
import { effectsOfTurn, FORECAST_OF_TEST_POLICY, ONE_STEP, TWO_STEPS } from "../../testing/telling.ts";
import { apply, askOf, type Turn, walk } from "../../testing/walk.ts";
import { type StreamCommand, StreamCommandSchema } from "../commands.ts";
import { type StreamEvent, StreamEventSchema } from "../events.ts";
import { ABSENT, isUrgent, type StreamState, type StreamStatus } from "../state.ts";

const SEEDS_THAT_REACH_EVERY_CHANGE = [1, 2];
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const say = { type: "SayUrgency", urgent: true } as const;
const takeBack = { type: "SayUrgency", urgent: false } as const;
const said = { type: "UrgencySaid" } as const;
const takenBack = { type: "UrgencyTakenBack" } as const;

const ANSWER_WHILE: Record<StreamStatus, "taken" | "refused"> = {
  absent: "refused",
  queued: "taken",
  planning: "taken",
  ready: "taken",
  running: "taken",
  verifying: "taken",
  diagnosing: "taken",
  replanning: "taken",
  analyzing: "taken",
  sealing: "taken",
  checking: "taken",
  assessing: "taken",
  reviewing: "taken",
  integrating: "taken",
  reverifying: "taken",
  proving: "taken",
  stopping: "taken",
  merged: "refused",
  parked: "taken",
  divided: "taken",
  inconsistent: "refused",
};

const isOfUrgency = ({ type }: StreamEvent) => type === "UrgencySaid" || type === "UrgencyTakenBack";

const changesReached = new Set<string>();
const stateOfEachStatus = new Map<string, StreamState>([
  [ABSENT.status, ABSENT],
  [UNREADABLE.status, UNREADABLE],
]);
const walksOfEachSeed = SEEDS_THAT_REACH_EVERY_CHANGE.map((seed) =>
  fc.sample(fc.tuple(plan, policy, choices), { numRuns: 2_000, seed }),
);
for (const [steps, limits, picks] of (await Promise.all(walksOfEachSeed)).flat()) {
  for (const { before, events, after } of walk(steps, limits, picks, true)) {
    stateOfEachStatus.set(after.status, leaveOutUrgency(after));
    for (const { type } of events.filter(isOfUrgency)) changesReached.add(`${type}, ${before.status}`);
  }
}

function stateOf(status: string): StreamState {
  const state = stateOfEachStatus.get(status);
  if (state === undefined) throw new Error(`No walk reached a stream that is ${status}.`);
  return state;
}

const statusesThat = (answer: "taken" | "refused") =>
  Object.entries(ANSWER_WHILE).flatMap(([status, given]) => (given === answer ? [status] : []));

function expectNothingElseChanged(turn: Turn): void {
  expect(leaveOutUrgency(turn.after)).toStrictEqual(leaveOutUrgency(turn.before));
  expect(askOf(turn.after)).toBe(askOf(turn.before));
  expect(isOpen(turn.after)).toBe(isOpen(turn.before));
  expect(effectsOfTurn(turn)).toEqual([]);
}

function expectUrgencySaidAndTakenBack(state: StreamState): void {
  const notUrgentYet = apply(state, takeBack, TEST_POLICY);
  expect(decide(state, takeBack, TEST_POLICY)).toStrictEqual({ ok: true, value: [] });
  expect(notUrgentYet.after).toStrictEqual(state);

  const first = apply(state, say, TEST_POLICY);
  expect(first.events).toStrictEqual([said]);
  expect(first.after).toStrictEqual({ ...state, urgent: true });
  expect(isUrgent(first.after)).toBe(true);
  expectNothingElseChanged(first);
  expect(decide(first.after, say, TEST_POLICY)).toStrictEqual({ ok: true, value: [] });

  const back = apply(first.after, takeBack, TEST_POLICY);
  expect(back.events).toStrictEqual([takenBack]);
  expect(back.after).toStrictEqual(state);
  expect(isUrgent(back.after)).toBe(false);
  expectNothingElseChanged(back);
}

describe("a stream told that it is urgent, and that it no longer is", () => {
  it.each(statusesThat("taken"))("says each in one event, and once, while it is %s", (status) => {
    expectUrgencySaidAndTakenBack(stateOf(status));
  });

  it.each(ParkReasonSchema.options)("says each in one event, and once, parked for %s", (reason) => {
    expectUrgencySaidAndTakenBack(parkedFor(reason));
  });

  it.each(statusesThat("refused"))("refuses both while it is %s", (status) => {
    const refusal = { ok: false, refusal: { reason: "unexpected_command", status } };
    for (const command of [say, takeBack]) {
      expect(decide(stateOf(status), command, TEST_POLICY)).toEqual(refusal);
      expect(decide({ ...stateOf(status), urgent: true }, command, TEST_POLICY)).toEqual(refusal);
    }
  });

  it.each(statusesThat("refused"))("has a log that makes no sense when it says one while %s", (status) => {
    for (const event of [said, takenBack]) {
      expect(evolve(stateOf(status), event)).toMatchObject({
        status: "inconsistent",
        event: event.type,
        previous: status,
      });
    }
  });
});

describe("a request that says it is urgent", () => {
  const INTENT = "Let the shop take payments again.";
  const ownStream = StreamIdSchema.parse("payments");
  const streamNames = { ownStream, existingStreams: new Set([ownStream]) };
  const opens = { type: "OpenStream", intent: INTENT } as const;
  const brings = { type: "PlanStream", intent: INTENT, plan: ONE_STEP } as const;

  it("opens a stream that says so right after its first event, planned by boros or not, and asks for nothing", () => {
    const opened = apply(ABSENT, { ...opens, urgent: true }, TEST_POLICY);
    expect(opened.events).toStrictEqual([{ type: "StreamOpened", intent: INTENT }, said]);
    const planned = apply(ABSENT, { ...brings, urgent: true }, TEST_POLICY);
    expect(planned.events).toStrictEqual([
      { type: "StreamPlanned", intent: INTENT, plan: ONE_STEP, forecast: FORECAST_OF_TEST_POLICY },
      said,
    ]);
    for (const [turn, silent] of [
      [opened, opens],
      [planned, brings],
    ] as const) {
      expect(turn.after).toStrictEqual({ ...apply(ABSENT, silent, TEST_POLICY).after, urgent: true });
      expect(effectsOfTurn(turn)).toEqual([]);
    }
  });

  it("says so before it is divided at once, and is urgent once it is divided", () => {
    const limits = { ...PolicySchema.parse({ ...TEST_POLICY, maxStepsPerStream: 1 }), streamNames };
    const decision = decide(ABSENT, { ...brings, plan: TWO_STEPS, urgent: true }, limits);
    const events = decision.ok ? decision.value : [];
    expect(events.map(({ type }) => type)).toEqual(["StreamPlanned", "UrgencySaid", "StreamDivided"]);
    expect(events.reduce(evolve, ABSENT)).toMatchObject({ status: "divided", urgent: true });
  });

  it("is the only one that says so: any other opens a stream that is not urgent", () => {
    for (const command of [opens, brings]) {
      const { events, after } = apply(ABSENT, command, TEST_POLICY);
      expect(events).toHaveLength(1);
      expect(Object.keys(after)).not.toContain("urgent");
      expect(isUrgent(after)).toBe(false);
    }
  });

  it("is read whole as a command, and may say nothing but that it is urgent", () => {
    for (const command of [opens, brings]) {
      expect(StreamCommandSchema.parse({ ...command, urgent: true })).toStrictEqual({
        ...command,
        urgent: true,
      });
      expect(StreamCommandSchema.safeParse({ ...command, urgent: false }).success).toBe(false);
    }
  });
});

describe("what is written of urgency", () => {
  it("is read back as it was written", () => {
    for (const command of [say, takeBack]) expect(StreamCommandSchema.parse(command)).toStrictEqual(command);
    for (const event of [said, takenBack]) expect(StreamEventSchema.parse(event)).toStrictEqual(event);
  });

  it.each([undefined, "true", 1])("is refused in a command that says %s", (urgent) => {
    expect(StreamCommandSchema.safeParse({ type: "SayUrgency", urgent }).success).toBe(false);
  });
});

describe("a life in which urgency was said and taken back", () => {
  const isOpening = ({ type }: StreamCommand) => type === "OpenStream" || type === "PlanStream";
  function urgencyToldBy(command: StreamCommand, before: StreamState): boolean | undefined {
    if (before.status === "absent") return "urgent" in command;
    if (command.type !== "SayUrgency" || ANSWER_WHILE[before.status] === "refused") return undefined;
    return command.urgent;
  }
  const lives = fc
    .tuple(plan, policy, choices, fc.boolean())
    .map(([steps, limits, picks, urgent]) =>
      walk(steps, limits, picks, true, (command) =>
        urgent && isOpening(command) ? StreamCommandSchema.parse({ ...command, urgent }) : command,
      ),
    );

  it("is reached by the walks, also of a stream that enters the trunk, is parked or is divided", () => {
    const reached = [...changesReached];
    for (const status of ["running", "verifying", "integrating", "parked", "divided"])
      expect(reached).toContain(`UrgencySaid, ${status}`);
    for (const status of ["verifying", "parked", "divided"])
      expect(reached).toContain(`UrgencyTakenBack, ${status}`);
  });

  it("is urgent exactly when that was the last thing said of it, whatever happened between", async () => {
    let urgentTurns = 0;
    await fc.assert(
      fc.property(lives, (turns) => {
        let lastSaid = false;
        for (const { command, before, after } of turns) {
          lastSaid = urgencyToldBy(command, before) ?? lastSaid;
          expect(isUrgent(after)).toBe(lastSaid);
          if (lastSaid) urgentTurns += 1;
        }
      }),
    );
    expect(urgentTurns).toBeGreaterThan(0);
  });

  it("has at every moment the state of the same log without those events, but for the urgency", async () => {
    let leftOut = 0;
    await fc.assert(
      fc.property(lives, (turns) => {
        let without = ABSENT;
        for (const turn of turns) {
          const others = turn.events.filter((event) => !isOfUrgency(event));
          leftOut += turn.events.length - others.length;
          without = others.reduce(evolve, without);
          expect(leaveOutUrgency(turn.after)).toStrictEqual(without);
          if (turn.command.type === "SayUrgency") expectNothingElseChanged(turn);
        }
      }),
    );
    expect(leftOut).toBeGreaterThan(0);
  });

  it("was taken up again by boros as often since it last made progress as without them", async () => {
    await fc.assert(
      fc.property(lives, actor, actor, (turns, whoSteers, whoSays) => {
        const history = turns.flatMap(({ events }) =>
          events.map((body) => ({ body, meta: { actor: isOfUrgency(body) ? whoSays : whoSteers } })),
        );
        const without = history.filter(({ body }) => !isOfUrgency(body));
        expect(revisitsSinceProgress(history)).toBe(revisitsSinceProgress(without));
      }),
    );
  });
});
