import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decide } from "../../decide/decide.ts";
import { evolve } from "../../evolve/evolve.ts";
import { ParkReasonSchema } from "../../plan/plan.ts";
import { isOpen } from "../../scheduling/open.ts";
import { revisitsSinceProgress } from "../../scheduling/revisit.ts";
import { actor, plan, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { parkedFor, UNREADABLE } from "../../testing/named-streams.ts";
import { effectsOfTurn } from "../../testing/telling.ts";
import { apply, askOf, type Turn, walk } from "../../testing/walk.ts";
import { type StreamCommand, StreamCommandSchema } from "../commands.ts";
import { type StreamEvent, StreamEventSchema } from "../events.ts";
import { MAX_LOST_OUTPUT_END_CHARS, MAX_SIGNAL_NAME_CHARS } from "../processes-ended.ts";
import { ABSENT, type StreamState, type StreamStatus } from "../state.ts";

const SAME_WALKS_EVERY_TIME = { numRuns: 1_000, seed: 1 };
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const least = { work: "gates", effect: "effect-7-setup", ending: { kind: "not_known" } };
const whole = {
  work: "run",
  effect: "effect-3",
  ending: { kind: "exit_code", exitCode: 1 },
  lastAliveAt: 1_700_000_000_000,
  ranForMs: 3_420_000,
  outputEnd: "The session could not go on.\n",
};

const commandOf = (facts: object): StreamCommand =>
  StreamCommandSchema.parse({ type: "RecordWorkStartLost", ...facts });
const eventOf = (facts: object): StreamEvent => StreamEventSchema.parse({ type: "WorkStartLost", ...facts });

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

function expectNothingChanged(turn: Turn): void {
  expect(turn.after).toStrictEqual(turn.before);
  expect(askOf(turn.after)).toBe(askOf(turn.before));
  expect(isOpen(turn.after)).toBe(isOpen(turn.before));
  expect(effectsOfTurn(turn)).toEqual([]);
}

function expectSaidWithNothingChanged(state: StreamState): void {
  for (const facts of [least, whole]) {
    const turn = apply(state, commandOf(facts), TEST_POLICY);
    expect(turn.events).toStrictEqual([{ type: "WorkStartLost", ...facts }]);
    expectNothingChanged(turn);
  }
}

const statusesThat = (answer: "taken" | "refused") =>
  Object.entries(ANSWER_WHILE).flatMap(([status, given]) => (given === answer ? [status] : []));

describe("a stream told that a start of its work was lost", () => {
  it.each(statusesThat("taken"))("says so in one event that changes nothing while it is %s", (status) => {
    expectSaidWithNothingChanged(stateOf(status));
  });

  it.each(ParkReasonSchema.options)("stays as it was, parked for %s", (reason) => {
    expectSaidWithNothingChanged(parkedFor(reason));
  });

  it.each(statusesThat("refused"))("refuses it while it is %s", (status) => {
    expect(decide(stateOf(status), commandOf(whole), TEST_POLICY)).toEqual({
      ok: false,
      refusal: { reason: "unexpected_command", status },
    });
  });

  it("has a log that makes no sense when nothing came before the event", () => {
    expect(evolve(ABSENT, eventOf(whole))).toEqual({
      status: "inconsistent",
      event: "WorkStartLost",
      previous: "absent",
    });
  });

  it("goes on saying which event could not follow when its log made no sense before", () => {
    const stopped = evolve(ABSENT, { type: "StreamResumed" });
    expect(evolve(stopped, eventOf(whole))).toStrictEqual(stopped);
  });
});

describe("a life in which starts of its work were lost", () => {
  it("has the state, the pending ask and the effects of the same life without it, at every moment", async () => {
    let recorded = 0;
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        let without = ABSENT;
        for (const turn of walk(steps, limits, picks, true)) {
          const { command, events, after } = turn;
          if (command.type === "RecordWorkStartLost") {
            expect(events).toStrictEqual([{ ...command, type: "WorkStartLost" }]);
            expectNothingChanged(turn);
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

  it("folds as the same history without those events", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const history = walk(steps, limits, picks, true).flatMap(({ events }) => events);
        const without = history.filter(({ type }) => type !== "WorkStartLost");
        expect(history.reduce(evolve, ABSENT)).toStrictEqual(without.reduce(evolve, ABSENT));
      }),
    );
  });

  it("was taken up again by boros as often since it last made progress as without it", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, actor, actor, (steps, limits, picks, whoSteers, whoRecords) => {
        const history = walk(steps, limits, picks, true).flatMap(({ events }) =>
          events.map((body) => ({
            body,
            meta: { actor: body.type === "WorkStartLost" ? whoRecords : whoSteers },
          })),
        );
        const without = history.filter(({ body }) => body.type !== "WorkStartLost");
        expect(revisitsSinceProgress(history)).toBe(revisitsSinceProgress(without));
      }),
    );
  });
});

describe("what is written of a start that was lost", () => {
  const written = [
    { type: "WorkStartLost", schema: StreamEventSchema },
    { type: "RecordWorkStartLost", schema: StreamCommandSchema },
  ];
  const longestSignal = "SIG".padEnd(MAX_SIGNAL_NAME_CHARS, "X");
  const longestOutputEnd = "x".repeat(MAX_LOST_OUTPUT_END_CHARS);

  it.each(written)("is in $type which work, how it ended and what else is known", ({ type, schema }) => {
    for (const within of [
      {},
      { work: "gates" },
      { ending: { kind: "exit_code", exitCode: 0 } },
      { ending: { kind: "signal", signal: "SIGKILL" } },
      { ending: { kind: "signal", signal: "SIGUSR1" } },
      { ending: { kind: "signal", signal: longestSignal } },
      { ending: { kind: "ended_by_boros" } },
      { ending: { kind: "not_known" } },
      { lastAliveAt: 1 },
      { ranForMs: 1 },
      { outputEnd: "x" },
      { outputEnd: longestOutputEnd },
    ]) {
      expect(schema.parse({ type, ...whole, ...within })).toStrictEqual({ type, ...whole, ...within });
    }
    expect(schema.parse({ type, ...least })).toStrictEqual({ type, ...least });
  });

  it.each([
    { work: "setup" },
    { work: undefined },
    { effect: "" },
    { effect: undefined },
    { ending: undefined },
    { ending: { kind: "stopped" } },
    { ending: { kind: "exit_code" } },
    { ending: { kind: "exit_code", exitCode: -1 } },
    { ending: { kind: "exit_code", exitCode: 1.5 } },
    { ending: { kind: "signal" } },
    { ending: { kind: "signal", signal: "" } },
    { ending: { kind: "signal", signal: `${longestSignal}X` } },
    { ending: { kind: "signal", signal: "SIG" } },
    { ending: { kind: "signal", signal: "KILL" } },
    { ending: { kind: "signal", signal: "sigkill" } },
    { ending: { kind: "signal", signal: "SIGKILL\n" } },
    { ending: { kind: "signal", signal: "\u001b[2JSIGKILL" } },
    { ending: { kind: "signal", signal: "SIGKILL\u001b[2J" } },
    { ending: { kind: "signal", signal: "SIGKILL and more" } },
    { lastAliveAt: 0 },
    { lastAliveAt: 1.5 },
    { ranForMs: 0 },
    { ranForMs: -1 },
    { ranForMs: 1.5 },
    { outputEnd: "" },
    { outputEnd: `${longestOutputEnd}x` },
  ])("is refused in the event and in the command with %j", (past) => {
    for (const { type, schema } of written) {
      expect(schema.safeParse({ type, ...whole, ...past }).success).toBe(false);
    }
  });
});
