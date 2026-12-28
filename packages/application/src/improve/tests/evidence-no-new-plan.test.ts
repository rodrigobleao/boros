import { InstantSchema, MAX_SUMMARY_CHARS, MS_PER_DAY } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../../ports.ts";
import { TEST_PROJECT } from "../../testing/fakes.ts";
import { failed, historyOfBodies, parked, planned } from "../../testing/stored.ts";
import { evidenceOf } from "../evidence.ts";

const NOW = InstantSchema.parse(30 * MS_PER_DAY + 5_000);
const SINCE = 23 * MS_PER_DAY;

const ofKind = (kind: string, ...histories: StoredEvent[][]) =>
  evidenceOf(TEST_PROJECT.id, histories, NOW).facts.filter((fact) => fact.startsWith(`${kind}: `));

/** What the kernel says first in the park of a stream whose new plan did not come. */
const NONE_CAME = "A new plan of what was left was asked for, and none came.";

/** The detail of such a park, as the kernel writes it: the words of the failure after it, cut to what a detail holds. */
const parkedWithoutPlan = (why: string) => parked(`${NONE_CAME} ${why}`.slice(0, MAX_SUMMARY_CHARS));

/** A run that says as much as a run may: the park of its stream has no room for all of it. */
const long = (letter: string) => ({ ...failed, why: `${letter.repeat(MAX_SUMMARY_CHARS - 1)}.` });

describe("a run of a stream that was parked when no new plan came", () => {
  it("is told once, by the park, which says its words after saying that no plan came", () => {
    const noPlan = historyOfBodies("no-plan", [
      [SINCE, planned()],
      [SINCE + 10, failed],
      [SINCE + 20, parkedWithoutPlan(failed.why)],
    ]);
    expect(ofKind("again", noPlan)).toEqual([]);
    expect(ofKind("parked", noPlan)).toEqual([
      `parked: no-plan, attempts_exhausted » 1 time. The last time: ${NONE_CAME} It gave up.`,
    ]);
  });

  it("is told by its words when the only work left was out of its reach, and once when the park says them", () => {
    const outOfReach = { ...failed, type: "RunOutOfReach", why: "Only the merge is left." };
    const wentOn = historyOfBodies("went-on", [
      [SINCE, planned()],
      [SINCE + 10, outOfReach],
    ]);
    expect(ofKind("again", wentOn)).toEqual([
      "again: a run ended without its work: Only the merge is left. » 1 time in 1 stream",
    ]);
    const stopped = historyOfBodies("stopped", [
      [SINCE, planned()],
      [SINCE + 10, outOfReach],
      [SINCE + 20, parked(outOfReach.why, "out_of_reach")],
    ]);
    expect(ofKind("again", stopped)).toEqual([]);
    expect(ofKind("parked", stopped)).toEqual([
      "parked: stopped, out_of_reach » 1 time. The last time: Only the merge is left.",
    ]);
  });

  it("is told, when it passed its time limit, in the words of any run without its work, and once when the park says them", () => {
    const pastLimit = { ...failed, type: "RunPastLimit", timeWentTo: "model", why: "The time ran out." };
    const wentOn = historyOfBodies("went-on", [
      [SINCE, planned()],
      [SINCE + 10, pastLimit],
    ]);
    expect(ofKind("again", wentOn)).toEqual([
      "again: a run ended without its work: The time ran out. » 1 time in 1 stream",
    ]);
    const stopped = historyOfBodies("stopped", [
      [SINCE, planned()],
      [SINCE + 10, pastLimit],
      [SINCE + 20, parkedWithoutPlan(pastLimit.why)],
    ]);
    expect(ofKind("again", stopped)).toEqual([]);
    expect(ofKind("parked", stopped)).toEqual([
      `parked: stopped, attempts_exhausted » 1 time. The last time: ${NONE_CAME} The time ran out.`,
    ]);
  });

  it("is told once also when the park cut its words short, and a run that said other words is still told", () => {
    const cut = historyOfBodies("cut", [
      [SINCE, planned()],
      [SINCE + 10, long("v")],
      [SINCE + 20, long("w")],
      [SINCE + 30, parkedWithoutPlan(long("w").why)],
    ]);
    expect(ofKind("parked", cut)).toHaveLength(1);
    const again = ofKind("again", cut);
    expect(again).toHaveLength(1);
    expect(again[0]).toMatch(/^again: a run ended without its work: vvvv.* » 1 time in 1 stream$/);
  });

  it("is still told when the park says the words of no run after saying that no plan came", () => {
    const other = historyOfBodies("other", [
      [SINCE, planned()],
      [SINCE + 10, failed],
      [SINCE + 20, parkedWithoutPlan("The gate tests failed.")],
    ]);
    expect(ofKind("again", other)).toEqual([
      "again: a run ended without its work: It gave up. » 1 time in 1 stream",
    ]);
  });
});
