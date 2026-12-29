import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decide } from "../../decide/decide.ts";
import { evolve } from "../../evolve/evolve.ts";
import { ParkReasonSchema } from "../../plan/plan.ts";
import { isOpen } from "../../scheduling/open.ts";
import { revisitsSinceProgress } from "../../scheduling/revisit.ts";
import { EffectIdSchema } from "../../shared/ids.ts";
import { actor, plan, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { parkedFor, UNREADABLE } from "../../testing/named-streams.ts";
import { effectsOfTurn } from "../../testing/telling.ts";
import { apply, askOf, type Turn, walk } from "../../testing/walk.ts";
import { StreamCommandSchema } from "../commands.ts";
import { StreamEventSchema } from "../events.ts";
import { ABSENT, type StreamState, type StreamStatus } from "../state.ts";

const SAME_WALKS_EVERY_TIME = { numRuns: 1_000, seed: 1 };
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const left = { work: "gates", effect: EffectIdSchema.parse("effect-7-setup"), count: 2 } as const;
const record = { type: "RecordProcessesEnded", ...left } as const;
const processesEnded = { type: "ProcessesEnded", ...left } as const;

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
  merged: "taken",
  parked: "taken",
  divided: "taken",
  inconsistent: "refused",
};

const stateOfEachStatus = new Map<string, StreamState>([
  [ABSENT.status, ABSENT],
  [UNREADABLE.status, UNREADABLE],
]);
for (const [steps, limits, picks] of await fc.sample(
  fc.tuple(plan, policy, choices),
  SAME_WALKS_EVERY_TIME,
)) {
  for (const { after } of walk(steps, limits, picks, true)) stateOfEachStatus.set(after.status, after);
}

function stateOf(status: string): StreamState {
  const state = stateOfEachStatus.get(status);
  if (state === undefined) throw new Error(`No walk reached a stream that is ${status}.`);
  return state;
}

function expectTakenWithNothingChanged(turn: Turn): void {
  expect(turn.after).toStrictEqual(turn.before);
  expect(askOf(turn.after)).toBe(askOf(turn.before));
  expect(isOpen(turn.after)).toBe(isOpen(turn.before));
  expect(effectsOfTurn(turn)).toEqual([]);
}

const statusesThat = (answer: "taken" | "refused") =>
  Object.entries(ANSWER_WHILE).flatMap(([status, given]) => (given === answer ? [status] : []));

describe("a stream told that processes which outlived its work were ended", () => {
  it.each(statusesThat("taken"))("says so in one event that changes nothing while it is %s", (status) => {
    const turn = apply(stateOf(status), record, TEST_POLICY);
    expect(turn.events).toStrictEqual([processesEnded]);
    expectTakenWithNothingChanged(turn);
  });

  it.each(ParkReasonSchema.options)("stays as it was, parked for %s", (reason) => {
    const turn = apply(parkedFor(reason), record, TEST_POLICY);
    expect(turn.events).toStrictEqual([processesEnded]);
    expectTakenWithNothingChanged(turn);
  });

  it.each(statusesThat("refused"))("refuses it while it is %s", (status) => {
    expect(decide(stateOf(status), record, TEST_POLICY)).toEqual({
      ok: false,
      refusal: { reason: "unexpected_command", status },
    });
  });

  it("has a log that makes no sense when nothing came before the event", () => {
    expect(evolve(ABSENT, processesEnded)).toEqual({
      status: "inconsistent",
      event: "ProcessesEnded",
      previous: "absent",
    });
  });

  it("goes on saying which event could not follow when its log made no sense before", () => {
    const stopped = evolve(ABSENT, { type: "StreamResumed" });
    expect(evolve(stopped, processesEnded)).toStrictEqual(stopped);
  });
});

describe("a life in which processes left by its work were ended", () => {
  it("has the state, the pending ask and the effects of the same life without it, at every moment", async () => {
    let recorded = 0;
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        let without = ABSENT;
        for (const turn of walk(steps, limits, picks, true)) {
          const { command, events, after } = turn;
          if (command.type === "RecordProcessesEnded") {
            const { work, effect, count } = command;
            expect(events).toStrictEqual([{ type: "ProcessesEnded", work, effect, count }]);
            expectTakenWithNothingChanged(turn);
            recorded += 1;
            continue;
          }
          const same = apply(without, command, turn.policy);
          expect(same.events).toStrictEqual(events);
          expect(same.after).toStrictEqual(after);
          expect(effectsOfTurn(same)).toEqual(effectsOfTurn(turn));
          without = same.after;
        }
      }),
    );
    expect(recorded).toBeGreaterThan(0);
  });

  it("was taken up again by boros as often since it last made progress as without it", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, actor, actor, (steps, limits, picks, whoSteers, whoRecords) => {
        const history = walk(steps, limits, picks, true).flatMap(({ events }) =>
          events.map((body) => ({
            body,
            meta: { actor: body.type === "ProcessesEnded" ? whoRecords : whoSteers },
          })),
        );
        const without = history.filter(({ body }) => body.type !== "ProcessesEnded");
        expect(revisitsSinceProgress(history)).toBe(revisitsSinceProgress(without));
      }),
    );
  });
});

describe("what is written of processes that were ended", () => {
  const longestId = "e".repeat(64);
  const written = [
    { form: "the event", schema: StreamEventSchema, whole: processesEnded },
    { form: "the command", schema: StreamCommandSchema, whole: record },
  ] as const;

  it.each(written)("is in $form the kind of work, the id of its effect and how many", ({ schema, whole }) => {
    for (const within of [{}, { work: "run" }, { count: 1 }, { effect: longestId }, { effect: "e" }]) {
      expect(schema.parse({ ...whole, ...within })).toStrictEqual({ ...whole, ...within });
    }
  });

  it.each([
    { count: 0 },
    { count: -1 },
    { count: 1.5 },
    { count: "2" },
    { count: undefined },
    { work: "setup" },
    { work: undefined },
    { effect: `${longestId}e` },
    { effect: "" },
    { effect: "effect 7" },
    { effect: undefined },
  ])("is refused in the event and in the command with %j", (past) => {
    for (const { schema, whole } of written) {
      expect(schema.safeParse({ ...whole, ...past }).success).toBe(false);
    }
  });
});
