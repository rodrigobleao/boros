import { MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { NO_REPLAN_POLICY, testApplication } from "../../testing/fakes.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { historyOf, oneStep, plan, stream, tell } from "../../testing/requests.ts";
import { historyToldBy, SINCE, signalsOfKind, UNTIL } from "../../testing/signals.ts";
import { opened, parked } from "../../testing/stored.ts";

const HOUR_MS = 60 * MS_PER_MINUTE;
const NO_PASS = "No try of the step passed.";
const resumed = { type: "StreamResumed" };
const letIn = { type: "StreamAuthorized", head: "a".repeat(40) };

const waitsIn = (...histories: Readonly<ReturnType<typeof historyToldBy>>[]) =>
  signalsOfKind("waited_for_person", histories);

const waited = (named: string[], waitedMs: number, firstWords = NO_PASS, reason = "attempts_exhausted") => ({
  kind: "waited_for_person",
  streams: { count: named.length, named },
  reason,
  firstWords,
  waitedMs,
});

describe("the hours that parked streams waited for a person", () => {
  it("are those from the park to the order of the person who took the stream up", () => {
    const history = historyToldBy("books", [
      [SINCE, opened],
      [SINCE + HOUR_MS, parked(NO_PASS), "boros"],
      [SINCE + 11 * HOUR_MS, resumed],
    ]);
    expect(waitsIn(history)).toStrictEqual([waited(["books"], 10 * HOUR_MS)]);
  });

  it("are also those of a change that a person let in", () => {
    const why = "The change is T3.";
    const history = historyToldBy("books", [
      [SINCE, parked(why, "needs_authorization"), "boros"],
      [SINCE + 2 * HOUR_MS, letIn],
    ]);
    expect(waitsIn(history)).toStrictEqual([waited(["books"], 2 * HOUR_MS, why, "needs_authorization")]);
  });

  it("are none when boros took the stream up by itself, or nobody did", () => {
    const park = [SINCE, parked(NO_PASS), "boros"] as const;
    expect(waitsIn(historyToldBy("books", [park, [SINCE + HOUR_MS, resumed, "boros"]]))).toEqual([]);
    expect(waitsIn(historyToldBy("books", [park]))).toEqual([]);
    expect(waitsIn(historyToldBy("books", [park, [SINCE + HOUR_MS, opened]]))).toEqual([]);
  });

  it("are counted from the last park, and not from one that boros ended", () => {
    const history = historyToldBy("books", [
      [SINCE, parked("The remote was away.", "effect_failed"), "boros"],
      [SINCE + HOUR_MS, resumed, "boros"],
      [SINCE + 3 * HOUR_MS, parked(NO_PASS), "boros"],
      [SINCE + 4 * HOUR_MS, resumed],
    ]);
    expect(waitsIn(history)).toStrictEqual([waited(["books"], HOUR_MS)]);
  });

  it.each([
    ["after another stream that ended", "after_ended"],
    ["by a decision", "cancelled"],
  ])("are none of a stream that was parked %s", (_why, reason) => {
    const history = historyToldBy("books", [
      [SINCE, parked("It ended.", reason)],
      [SINCE + HOUR_MS, resumed],
    ]);
    expect(waitsIn(history)).toEqual([]);
  });

  it.each([
    ["was parked before the days and taken up inside them", SINCE - HOUR_MS, SINCE + HOUR_MS, HOUR_MS],
    ["was parked inside the days and taken up after them", UNTIL - HOUR_MS, UNTIL + HOUR_MS, HOUR_MS],
    ["waited longer than the days", SINCE - 1, UNTIL + 1, UNTIL - SINCE],
    ["was taken up a millisecond into the days", SINCE - HOUR_MS, SINCE + 1, 1],
  ])("are only those inside the days, of a stream that %s", (_when, from, to, expected) => {
    const history = historyToldBy("books", [
      [from, parked(NO_PASS), "boros"],
      [to, resumed],
    ]);
    expect(waitsIn(history)).toStrictEqual([waited(["books"], expected)]);
  });

  it.each([
    ["taken up as the days began", SINCE - HOUR_MS, SINCE],
    ["parked as the days ended", UNTIL, UNTIL + HOUR_MS],
    ["taken up at the instant it was parked", SINCE + 1, SINCE + 1],
  ])("are none of a stream that was %s", (_when, from, to) => {
    const history = historyToldBy("books", [
      [from, parked(NO_PASS), "boros"],
      [to, resumed],
    ]);
    expect(waitsIn(history)).toEqual([]);
  });

  it("are added up for one cause, over the streams it parked and the times it parked each", () => {
    const stoppedAt = (commit: string, pid: number) =>
      parked(`The push of ${commit} failed after ${pid} seconds.`, "effect_failed");
    const books = historyToldBy("books", [
      [SINCE, stoppedAt("9f86d08", 7), "boros"],
      [SINCE + HOUR_MS, resumed],
      [SINCE + 2 * HOUR_MS, stoppedAt("60303ae22b99", 1_200), "boros"],
      [SINCE + 4 * HOUR_MS, resumed],
    ]);
    const maps = historyToldBy("maps", [
      [SINCE + 1, stoppedAt("c01dbee5", 31), "boros"],
      [SINCE + 1 + 4 * HOUR_MS, resumed],
    ]);
    expect(waitsIn(maps, books)).toStrictEqual([
      waited(["books", "maps"], 7 * HOUR_MS, "The push of 9f86d08 failed after 7 seconds.", "effect_failed"),
    ]);
  });

  it("are told apart by the reason and by the words, the most hours first", () => {
    const waitOf = (id: string, hours: number, detail: string, reason: string) =>
      historyToldBy(id, [
        [SINCE, parked(detail, reason), "boros"],
        [SINCE + hours * HOUR_MS, resumed],
      ]);
    expect(
      waitsIn(
        waitOf("books", 1, NO_PASS, "attempts_exhausted"),
        waitOf("maps", 3, NO_PASS, "conflict"),
        waitOf("notes", 2, "It gave up.", "attempts_exhausted"),
      ),
    ).toStrictEqual([
      waited(["maps"], 3 * HOUR_MS, NO_PASS, "conflict"),
      waited(["notes"], 2 * HOUR_MS, "It gave up."),
      waited(["books"], HOUR_MS),
    ]);
  });
});

describe("the hours that a stream at work waited", () => {
  it("are told once its owner takes it up", async () => {
    const clock = handClock(SINCE);
    const app = testApplication({ policy: NO_REPLAN_POLICY, clock });
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "1 failed" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(waitsIn(await historyOf(app, stream))).toEqual([]);

    clock.advance(HOUR_MS);
    await tell(app, stream, { type: "ResumeStream" });

    expect(waitsIn(await historyOf(app, stream))).toStrictEqual([waited([stream], HOUR_MS)]);
  });

  it("are not told when boros takes it up again after something it needed failed", async () => {
    const clock = handClock(SINCE);
    const app = testApplication({ clock });
    app.world.onRun = () => {
      throw new Error("The registry did not answer.");
    };
    await plan(app, stream, oneStep);

    await runPastPauses(app, clock);
    clock.advance(HOUR_MS);
    await runUntilIdle(app);

    const history = await historyOf(app, stream);
    expect(history.map(({ body }) => body.type)).toContain("StreamResumed");
    expect(waitsIn(history)).toEqual([]);
  });
});
