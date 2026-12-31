import { InstantSchema, MS_PER_DAY, MS_PER_MINUTE, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../../ports.ts";
import { TEST_PROJECT } from "../../testing/fakes.ts";
import { failed, historyOfBodies, planned, refused } from "../../testing/stored.ts";
import { evidenceOf } from "../evidence.ts";

const NOW = InstantSchema.parse(30 * MS_PER_DAY + 5_000);
const SINCE = 23 * MS_PER_DAY;

const ofKind = (kind: string, ...histories: StoredEvent[][]) =>
  evidenceOf(TEST_PROJECT.id, histories, NOW).facts.filter((fact) => fact.startsWith(`${kind}: `));

/** A run that ended without its work after a session of one minute. */
const ran = { ...failed, usage: { ...NO_USAGE, durationMs: MS_PER_MINUTE } };

describe("the time that a long stream took", () => {
  it("counts the minutes of the sessions and the gates of a stream, and says its wait apart when it was most of its time", () => {
    const minutes = (count: number) => SINCE + count * MS_PER_MINUTE;
    const waited = historyOfBodies("waited", [
      [SINCE, planned()],
      [minutes(20), ran],
      [minutes(30), ran],
      [minutes(40), ran],
      [minutes(50), ran],
      [minutes(52), refused("tests")],
      [minutes(55), { type: "GatesAskedAgain", purpose: "step", gate: "lint", detail: "late" }],
      [minutes(59), { type: "GatesPassed", purpose: "step" }],
    ]);
    // Four sessions of a minute, and gates of two, three and four minutes: the rest of the 59 minutes was a wait.
    expect(ofKind("long", waited)).toEqual([
      "long: waited » took 4 sessions and 13 minutes for 1 step after a wait of 46 minutes, and is inconsistent",
    ]);
  });

  it("counts both parts of a round of gates: the ones of this machine, and the checks at the remote after them", () => {
    const minutes = (count: number) => SINCE + count * MS_PER_MINUTE;
    const checked = historyOfBodies("checked", [
      [SINCE, planned()],
      [minutes(1), ran],
      [minutes(2), ran],
      [minutes(3), ran],
      [minutes(4), ran],
      [minutes(9), { type: "ChecksAwaited", purpose: "step" }],
      [minutes(29), { type: "GatesPassed", purpose: "step" }],
    ]);
    // Four sessions of a minute, five minutes of gates here and twenty of checks there: nothing was a wait.
    expect(ofKind("long", checked)).toEqual([
      "long: checked » took 4 sessions and 29 minutes for 1 step, and is inconsistent",
    ]);
  });

  it("counts the minutes of gates after which it was said how a mend went", () => {
    const minutes = (count: number) => SINCE + count * MS_PER_MINUTE;
    const mended = historyOfBodies("mended", [
      [SINCE, planned()],
      [minutes(1), ran],
      [minutes(2), ran],
      [minutes(3), ran],
      [minutes(4), ran],
      [minutes(9), { type: "MendWent", way: { kind: "short" } }],
      [minutes(9), { type: "GatesPassed", purpose: "step" }],
    ]);
    expect(ofKind("long", mended)).toEqual([
      "long: mended » took 4 sessions and 9 minutes for 1 step, and is inconsistent",
    ]);
  });

  it("counts the minutes that gates took before it was known that they could not run", () => {
    const minutes = (count: number) => SINCE + count * MS_PER_MINUTE;
    const notRun = historyOfBodies("not-run", [
      [SINCE, planned()],
      [minutes(1), ran],
      [minutes(2), ran],
      [minutes(3), ran],
      [minutes(4), ran],
      [minutes(9), { type: "GatesCouldNotRun", purpose: "step", gate: "tests", detail: "no" }],
    ]);
    expect(ofKind("long", notRun)).toEqual([
      "long: not-run » took 4 sessions and 9 minutes for 1 step, and is inconsistent",
    ]);
  });

  it("tells the same of a stream when processes left by its gates were ended in a round, after it and once it is over", () => {
    const minutes = (count: number) => SINCE + count * MS_PER_MINUTE;
    const processesEnded = { type: "ProcessesEnded", work: "gates", effect: "effect-7", count: 1 };
    const told = historyOfBodies("left-processes", [
      [SINCE, planned()],
      [minutes(1), ran],
      [minutes(2), ran],
      [minutes(3), ran],
      [minutes(4), ran],
      [minutes(8), processesEnded],
      [minutes(9), { type: "GatesPassed", purpose: "step" }],
      [minutes(10), processesEnded],
      [minutes(11), { type: "StreamMerged", commit: "c".repeat(40) }],
      [minutes(90), processesEnded],
    ]);
    expect(ofKind("long", told)).toEqual([
      "long: left-processes » took 4 sessions and 9 minutes for 1 step, and is inconsistent",
    ]);
  });

  it("counts no time for a round of gates that no event came before", () => {
    const gatedFirst = historyOfBodies("gated-first", [
      [SINCE, { type: "GatesPassed", purpose: "step" }],
      [SINCE + MS_PER_MINUTE, ran],
      [SINCE + 2 * MS_PER_MINUTE, ran],
      [SINCE + 3 * MS_PER_MINUTE, ran],
    ]);
    expect(ofKind("long", gatedFirst)[0]).toMatch(
      /^long: gated-first » took 3 sessions and 3 minutes for 0 steps, and is /,
    );
  });

  it("says no wait of a stream whose wait was half of its time or less", () => {
    const spanning = (last: number) =>
      historyOfBodies("busy", [
        [SINCE, planned()],
        [SINCE + 2 * MS_PER_MINUTE, ran],
        [SINCE + 4 * MS_PER_MINUTE, ran],
        [SINCE + 6 * MS_PER_MINUTE, ran],
        [SINCE + last, ran],
      ]);
    expect(ofKind("long", spanning(8 * MS_PER_MINUTE))).toEqual([
      "long: busy » took 4 sessions and 4 minutes for 1 step, and is inconsistent",
    ]);
    expect(ofKind("long", spanning(8 * MS_PER_MINUTE + 1))).toEqual([
      "long: busy » took 4 sessions and 4 minutes for 1 step after a wait of 4 minutes, and is inconsistent",
    ]);
  });

  it("says no wait that rounds to no minute, however much of the time of the stream it was", () => {
    const quick = (wait: number) =>
      historyOfBodies("quick", [
        [SINCE, planned()],
        ...[1, 2, 3, 4].map((n): [number, unknown] => [SINCE + (n * wait) / 4, failed]),
      ]);
    // Its sessions say they took no time: all of its time was a wait.
    expect(ofKind("long", quick(4))).toEqual([
      "long: quick » took 4 sessions and 0 minutes for 1 step, and is inconsistent",
    ]);
    expect(ofKind("long", quick(MS_PER_MINUTE / 2 - 4))).toEqual([
      "long: quick » took 4 sessions and 0 minutes for 1 step, and is inconsistent",
    ]);
    expect(ofKind("long", quick(MS_PER_MINUTE / 2))).toEqual([
      "long: quick » took 4 sessions and 0 minutes for 1 step after a wait of 1 minute, and is inconsistent",
    ]);
  });

  it("says nothing of a stream with no event", () => {
    expect(ofKind("long", [])).toEqual([]);
  });

  it("ends at its entry into the trunk: what was read of the trunk after it is no wait", () => {
    const entered = historyOfBodies("entered", [
      [SINCE, planned()],
      [SINCE + MS_PER_MINUTE, ran],
      [SINCE + 2 * MS_PER_MINUTE, ran],
      [SINCE + 3 * MS_PER_MINUTE, ran],
      [SINCE + 4 * MS_PER_MINUTE, ran],
      [SINCE + 10 * MS_PER_MINUTE, { type: "StreamMerged", commit: "c".repeat(40) }],
      [SINCE + 60 * MS_PER_MINUTE, { type: "TrunkPassed" }],
    ]);
    expect(ofKind("long", entered)).toEqual([
      "long: entered » took 4 sessions and 4 minutes for 1 step after a wait of 6 minutes, and is inconsistent",
    ]);
  });
});
