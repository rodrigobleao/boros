import { describe, expect, expectTypeOf, it } from "vitest";
import { EffectIdSchema } from "../../shared/ids.ts";
import { InstantSchema } from "../../shared/instant.ts";
import {
  chooseRoundsToSendNow,
  type EntryRound,
  type JobsOfSentRound,
  type NextOfLine,
  orderRoundsToSend,
  type RoundInLine,
  type RoundsToSendNow,
  TIME_TO_LIST_JOBS_OF_ROUND_MS,
} from "../round-line.ts";

const NOW_MS = 1_000_000_000;
const NOW = InstantSchema.parse(NOW_MS);

const inLine = (
  name: string,
  isStreamUrgent = false,
  purpose: RoundInLine["purpose"] = "step",
): RoundInLine => ({ round: EffectIdSchema.parse(name), purpose, isStreamUrgent });

const entering = (name: string, isStreamUrgent = false): EntryRound => ({
  round: EffectIdSchema.parse(name),
  purpose: "integration",
  isStreamUrgent,
});

const notListedFor = (ms: number): JobsOfSentRound => ({
  kind: "not_listed",
  sentAt: InstantSchema.parse(NOW_MS - ms),
});

const JOB_WAITS: JobsOfSentRound = { kind: "job_waits" };
const NO_JOB_WAITS: JobsOfSentRound = { kind: "no_job_waits" };
const COULD_NOT_SAY: JobsOfSentRound = { kind: "forge_could_not_say" };

const FIRST = inLine("first");
const SECOND = inLine("second", false, "change");

const nextWith = (...sent: JobsOfSentRound[]) =>
  chooseRoundsToSendNow(orderRoundsToSend([FIRST, SECOND]), sent, NOW).next;

describe("the order in which rounds of remote checks are sent", () => {
  it("has the rounds of urgent streams first, and in each group the one asked first", () => {
    const asked = [inLine("a"), inLine("b", true), inLine("c", false, "change"), inLine("d", true, "change")];

    const { atOnce, line } = orderRoundsToSend(asked);

    expect(line.map(({ round }) => round)).toEqual(["b", "d", "a", "c"]);
    expect(atOnce).toEqual([]);
  });

  it("keeps the rounds of streams that enter the trunk out of the line, urgent or not", () => {
    const asked = [inLine("a"), entering("b"), inLine("c", true), entering("d", true)];

    const { atOnce, line } = orderRoundsToSend(asked);

    expect(atOnce.map(({ round }) => round)).toEqual(["b", "d"]);
    expect(line.map(({ round }) => round)).toEqual(["c", "a"]);
  });
});

describe("the round of the line that may be sent now", () => {
  it("is the first when no round was sent before", () => {
    expect(nextWith()).toEqual({ kind: "send", round: FIRST });
  });

  it("is the first when no job of the rounds sent waits", () => {
    expect(nextWith(NO_JOB_WAITS, NO_JOB_WAITS)).toEqual({ kind: "send", round: FIRST });
  });

  it("is the first when the forge could not say what waits", () => {
    expect(nextWith(COULD_NOT_SAY)).toEqual({ kind: "send", round: FIRST });
  });

  it("is none while a job of any round sent waits for a machine", () => {
    expect(nextWith(NO_JOB_WAITS, JOB_WAITS)).toEqual({ kind: "held_by_waiting_job" });
    expect(nextWith(COULD_NOT_SAY, JOB_WAITS)).toEqual({ kind: "held_by_waiting_job" });
    expect(nextWith(notListedFor(0), JOB_WAITS)).toEqual({ kind: "held_by_waiting_job" });
  });

  it("is none while the jobs of a round just sent are not listed", () => {
    expect(nextWith(notListedFor(0))).toEqual({ kind: "held_by_jobs_not_listed" });
    expect(nextWith(NO_JOB_WAITS, notListedFor(1))).toEqual({ kind: "held_by_jobs_not_listed" });
    expect(nextWith(COULD_NOT_SAY, notListedFor(1))).toEqual({ kind: "held_by_jobs_not_listed" });
  });

  it("waits three minutes for the jobs of a round to be listed, and no longer", () => {
    expect(TIME_TO_LIST_JOBS_OF_ROUND_MS).toBe(180_000);
    expect(nextWith(notListedFor(TIME_TO_LIST_JOBS_OF_ROUND_MS - 1))).toEqual({
      kind: "held_by_jobs_not_listed",
    });
    expect(nextWith(notListedFor(TIME_TO_LIST_JOBS_OF_ROUND_MS))).toEqual({ kind: "send", round: FIRST });
    expect(nextWith(notListedFor(TIME_TO_LIST_JOBS_OF_ROUND_MS + 1))).toEqual({ kind: "send", round: FIRST });
  });

  it("is still held by a round just sent when an older one was ignored by the forge", () => {
    expect(nextWith(notListedFor(TIME_TO_LIST_JOBS_OF_ROUND_MS), notListedFor(1))).toEqual({
      kind: "held_by_jobs_not_listed",
    });
  });

  it("is the first when the clock was set back to before the round was sent", () => {
    expect(nextWith(notListedFor(-1))).toEqual({ kind: "send", round: FIRST });
  });

  it("is none when the line is empty, whatever waits at the forge", () => {
    for (const sent of [[], [JOB_WAITS], [notListedFor(0)], [NO_JOB_WAITS], [COULD_NOT_SAY]]) {
      expect(chooseRoundsToSendNow(orderRoundsToSend([]), sent, NOW)).toEqual({
        atOnce: [],
        next: { kind: "line_empty" },
      });
    }
  });
});

describe("the answer to which rounds may be sent", () => {
  it("sends the round of a stream entering the trunk also while the line is held", () => {
    const order = orderRoundsToSend([FIRST, entering("entry"), SECOND]);

    expect(chooseRoundsToSendNow(order, [JOB_WAITS], NOW)).toEqual({
      atOnce: [entering("entry")],
      next: { kind: "held_by_waiting_job" },
    });
    expect(chooseRoundsToSendNow(order, [NO_JOB_WAITS], NOW)).toEqual({
      atOnce: [entering("entry")],
      next: { kind: "send", round: FIRST },
    });
  });

  it("has no way to say that a round at the forge is cancelled", () => {
    expectTypeOf<keyof RoundsToSendNow>().toEqualTypeOf<"atOnce" | "next">();
    expectTypeOf<NextOfLine["kind"]>().toEqualTypeOf<
      "line_empty" | "held_by_waiting_job" | "held_by_jobs_not_listed" | "send"
    >();
  });
});
