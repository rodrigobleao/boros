import { InstantSchema, MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { summaryOf } from "../../reports/summary.ts";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { type FakeEnding, testApplication } from "../../testing/fakes.ts";
import { POLICY_OF_SHORT_LADDER } from "../../testing/ladder-end.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../../testing/requests.ts";
import { gateRefusalBehindPark } from "../gate-refusal-behind-park.ts";

const HOLD_MS = 30 * MS_PER_MINUTE;
const LAST_REFUSAL = { gate: "tests", detail: "src/b.ts:2 is wrong" };
const GO_ON = { answer: "go_on", why: "Each round was refused on another line." };
const STOP = { answer: "stop", why: "The shop keeps no price to export." };
const DONE: FakeEnding = { kind: "succeeded", summary: "done" };
const GAVE_UP: FakeEnding = { kind: "failed", why: "it does not build" };

function streamRefusedTwice(answers: unknown[], runs: FakeEnding[] = []) {
  const clock = handClock();
  const app = testApplication({
    policy: POLICY_OF_SHORT_LADDER,
    clock,
  });
  const lines = ["src/a.ts:1", "src/b.ts:2"];
  app.world.onRun = () => runs.shift() ?? DONE;
  app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: `${lines.shift()} is wrong` });
  app.world.onAnalyze = () => answers.shift();
  return { app, clock };
}

describe("the refusal of a gate behind the park of a stream that its analyst stopped", () => {
  it("is the last one, past an analyst that was put off, failed and then said to stop, and the summary tells it", async () => {
    const answers: unknown[] = [];
    const { app, clock } = streamRefusedTwice(answers);
    const until = InstantSchema.parse(clock.now() + HOLD_MS);
    answers.push(
      { kind: "postponed", why: "out of quota", until },
      { kind: "failed", why: "it crashed" },
      STOP,
    );
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    clock.advance(HOLD_MS);
    await runUntilIdle(app);

    const history = await historyOf(app, stream);
    expect(history.map(({ body }) => body.type).slice(-6)).toEqual([
      "GatesFailed",
      "AnalystAskedAtLadderEnd",
      "AnalystPostponed",
      "AnalystFailed",
      "AnalystSaidStopAtLadderEnd",
      "StreamParked",
    ]);
    expect(gateRefusalBehindPark(history)).toEqual(LAST_REFUSAL);
    const { stopped } = summaryOf([history], InstantSchema.parse(0), InstantSchema.parse(clock.now() + 1));
    expect(stopped).toMatchObject([
      { reason: "attempts_exhausted", detail: STOP.why, gatePrinted: LAST_REFUSAL.detail },
    ]);
  });

  it("is found when the stream was cancelled while the analyst waited, and taken up again before the stop", async () => {
    const answers: unknown[] = [];
    const { app, clock } = streamRefusedTwice(answers);
    const until = InstantSchema.parse(clock.now() + HOLD_MS);
    answers.push({ kind: "postponed", why: "out of quota", until }, STOP);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    await tell(app, stream, { type: "CancelStream", why: "Dropped." });
    await tell(app, stream, { type: "ResumeStream" });
    clock.advance(HOLD_MS);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", detail: STOP.why });
    expect(gateRefusalBehindPark(await historyOf(app, stream))).toEqual(LAST_REFUSAL);
  });

  it("is none when the runs after a go on gave up: what the gate refused before it is not why the stream stopped", async () => {
    const answers = [GO_ON, STOP];
    const { app } = streamRefusedTwice(answers, [DONE, DONE, GAVE_UP, GAVE_UP]);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(answers).toEqual([]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", detail: STOP.why });
    expect(gateRefusalBehindPark(await historyOf(app, stream))).toBeUndefined();
  });
});
