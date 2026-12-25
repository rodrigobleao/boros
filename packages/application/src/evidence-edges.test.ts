import { InstantSchema, MS_PER_DAY } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { evidenceOf } from "./evidence.ts";
import type { StoredEvent } from "./ports.ts";
import { TEST_PROJECT } from "./testing/fakes.ts";
import {
  failed,
  historyOfBodies,
  opened,
  parked,
  planned,
  refused,
  rejected,
  rescued,
  stored,
} from "./testing/stored.ts";

const NOW = InstantSchema.parse(30 * MS_PER_DAY + 5_000);
const SINCE = 23 * MS_PER_DAY;
const _HEADING = "What boros measured in the work of the project shop in the last 7 days, one fact a line:";

const factsOf = (...histories: StoredEvent[][]) => evidenceOf(TEST_PROJECT.id, histories, NOW).facts;
const ofKind = (kind: string, ...histories: StoredEvent[][]) =>
  factsOf(...histories).filter((fact) => fact.startsWith(`${kind}: `));

describe("the window of what boros measured", () => {
  it("reads an event from its first instant, and none from the instant before", () => {
    const told = "gate: tests » refused work 1 time in 1 stream. The last time: no";
    const at = (when: number) =>
      historyOfBodies("books", [
        [0, opened],
        [when, refused("tests")],
      ]);
    expect(factsOf(at(SINCE))).toContain(told);
    expect(factsOf(at(SINCE - 1))).not.toContain(told);
  });

  it("names a stream that boros opened for itself from its first instant, and no stream that someone asked for", () => {
    const own = (when: number, system: boolean) => [stored("improve-lint", 1, when, opened, system)];
    const told = ["own: improve-lint » boros asked for it by itself, and it is queued"];
    expect(ofKind("own", own(SINCE, true))).toEqual(told);
    expect(ofKind("own", own(SINCE - 1, true))).toEqual([]);
    expect(ofKind("own", own(SINCE, false))).toEqual([]);
  });

  it("names a stream that took too many sessions when it was opened in it, from its first instant", () => {
    const long = (when: number) =>
      historyOfBodies("books", [
        [when, planned()],
        [SINCE + 60_000, failed],
        [SINCE + 90_000, failed],
        [SINCE + 120_000, failed],
        [SINCE + 150_000, failed],
      ]);
    expect(ofKind("long", long(SINCE))).toHaveLength(1);
    // Its sessions say they took no time, so the two minutes and a half between its first and last events were a wait.
    expect(ofKind("long", long(SINCE))[0]).toMatch(
      /^long: books » took 4 sessions and 0 minutes for 1 step after a wait of 3 minutes, and is /,
    );
    expect(ofKind("long", long(SINCE - 1))).toEqual([]);
    expect(ofKind("again", long(SINCE))).toEqual([
      "again: a run ended without its work: It gave up. » 4 times in 1 stream",
    ]);
  });
});

describe("a fact of what boros measured", () => {
  it("is one line of three hundred characters at most, and repeats of what was said its first words", () => {
    const printed = `FAIL a.test.ts\n  expected ${"x".repeat(400)}`;
    const [gate] = ofKind(
      "gate",
      historyOfBodies("books", [
        [SINCE, opened],
        [SINCE, refused("tests", printed)],
      ]),
    );
    expect(gate).toBe(
      `gate: tests » refused work 1 time in 1 stream. The last time: FAIL a.test.ts expected ${"x".repeat(130)} [cut]`,
    );

    const long = historyOfBodies("books", [
      [SINCE, planned([`a\n b ${"y".repeat(400)}`])],
      [SINCE, parked("no")],
    ]);
    const [assumed] = ofKind("assumed", long);
    expect(assumed?.length).toBeLessThanOrEqual(300);
    expect(assumed?.startsWith("assumed: books: a b yyy")).toBe(true);
    expect(assumed?.endsWith("yyy [cut] » its planner took this for granted")).toBe(true);
  });

  it("counts the parks of a stream for one reason, says the last one, and puts the stream parked last first", () => {
    const twice = historyOfBodies("held", [
      [SINCE, opened],
      [SINCE + 10, parked("It clashed.", "conflict")],
      [SINCE + 30, parked("It still clashes.", "conflict")],
    ]);
    const once = (stream: string, when: number) =>
      historyOfBodies(stream, [
        [SINCE, opened],
        [when, parked("No.")],
      ]);

    expect(
      ofKind("parked", once("b", SINCE + 20), twice, once("a", SINCE + 20), once("z", SINCE + 40)),
    ).toEqual([
      "parked: z, attempts_exhausted » 1 time. The last time: No.",
      "parked: held, conflict » 2 times. The last time: It still clashes.",
      "parked: a, attempts_exhausted » 1 time. The last time: No.",
      "parked: b, attempts_exhausted » 1 time. The last time: No.",
    ]);
  });

  it("says nothing of a stream whose change ended above what its request lets into the trunk: nothing went wrong in it", () => {
    const above = historyOfBodies("held", [
      [SINCE, planned(["Prices are in cents."])],
      [SINCE + 10, parked("The change is T3.", "needs_authorization")],
    ]);
    const { facts, signals } = evidenceOf(TEST_PROJECT.id, [above], NOW);
    expect(facts.filter((fact) => !fact.startsWith("numbers: "))).toEqual([]);
    expect(signals).toBe(0);
    const stopped = historyOfBodies("held", [
      [SINCE, planned(["Prices are in cents."])],
      [SINCE + 10, parked("No.")],
    ]);
    expect(ofKind("parked", stopped)).toHaveLength(1);
    expect(ofKind("assumed", stopped)).toEqual([
      "assumed: held: Prices are in cents. » its planner took this for granted",
    ]);
  });

  it("tells a run that ended without its work once, by the park of its stream when the stream was parked after it", () => {
    const gaveUp = historyOfBodies("gave-up", [
      [SINCE, planned(["It is small."])],
      [SINCE + 10, failed],
      [SINCE + 20, failed],
      [SINCE + 30, parked("It gave up.")],
    ]);
    const factsOfIt = factsOf(gaveUp).filter((fact) => !fact.startsWith("numbers: "));
    expect(factsOfIt).toEqual([
      "parked: gave-up, attempts_exhausted » 1 time. The last time: It gave up.",
      "assumed: gave-up: It is small. » its planner took this for granted",
    ]);
    expect(evidenceOf(TEST_PROJECT.id, [gaveUp], NOW).signals).toBe(1);
  });

  it("still tells a run whose words the park of its stream does not say: another cause, or a park for another reason", () => {
    const late = { ...failed, why: "The run passed its time limit of 30 minutes." };
    const twoCauses = historyOfBodies("two-causes", [
      [SINCE, planned()],
      [SINCE + 10, late],
      [SINCE + 20, { ...failed, attempt: 2 }],
      [SINCE + 30, parked("It gave up.")],
    ]);
    expect(ofKind("again", twoCauses)).toEqual([
      "again: a run ended without its work: The run passed its time limit of 30 minutes. » 1 time in 1 stream",
    ]);
    const cancelled = historyOfBodies("cancel", [
      [SINCE, planned()],
      [SINCE + 10, late],
      [SINCE + 20, parked("Cancelled by the owner.", "cancelled")],
    ]);
    expect(ofKind("again", cancelled)).toEqual([
      "again: a run ended without its work: The run passed its time limit of 30 minutes. » 1 time in 1 stream",
    ]);
    // Words that only end like those of the run are other words.
    const alike = historyOfBodies("alike", [
      [SINCE, planned()],
      [SINCE + 10, failed],
      [SINCE + 20, parked("Then It gave up.")],
    ]);
    expect(ofKind("again", alike)).toEqual([
      "again: a run ended without its work: It gave up. » 1 time in 1 stream",
    ]);
  });

  it("still tells a run that ended without its work when its stream went on, was parked before it, or was parked only to be let in", () => {
    const wentOn = historyOfBodies("went-on", [
      [SINCE, planned()],
      [SINCE + 10, failed],
      [SINCE + 20, { type: "StreamMerged", commit: "a".repeat(40) }],
    ]);
    const parkedBefore = historyOfBodies("parked-before", [
      [SINCE, planned()],
      [SINCE + 10, parked("It clashed.", "conflict")],
      [SINCE + 20, failed],
    ]);
    const above = historyOfBodies("above", [
      [SINCE, planned()],
      [SINCE + 10, failed],
      [SINCE + 20, parked("The change is T3.", "needs_authorization")],
    ]);
    const told = (...histories: StoredEvent[][]) => ofKind("again", ...histories);
    expect(told(wentOn)).toEqual(["again: a run ended without its work: It gave up. » 1 time in 1 stream"]);
    expect(told(parkedBefore)).toEqual([
      "again: a run ended without its work: It gave up. » 1 time in 1 stream",
    ]);
    expect(told(above)).toEqual(["again: a run ended without its work: It gave up. » 1 time in 1 stream"]);
    // A park tells the runs of its own stream, and of no other.
    expect(
      told(wentOn, parkedBefore, above, historyOfBodies("other", [[SINCE + 30, parked("No.")]])),
    ).toEqual(["again: a run ended without its work: It gave up. » 3 times in 3 streams"]);
  });

  it("names the gate that refused the most first, then by name, with what it said the last time, whatever the order of the streams", () => {
    const late = historyOfBodies("late", [
      [SINCE, opened],
      [SINCE + 90, refused("tests", "the last")],
      [SINCE + 5, refused("zeta")],
    ]);
    const early = historyOfBodies("early", [
      [SINCE, opened],
      [SINCE + 10, refused("tests", "the first")],
      [SINCE + 5, refused("alpha")],
    ]);

    expect(ofKind("gate", late, early)).toEqual([
      "gate: tests » refused work 2 times in 2 streams. The last time: the last",
      "gate: alpha » refused work 1 time in 1 stream. The last time: no",
      "gate: zeta » refused work 1 time in 1 stream. The last time: no",
    ]);
    expect(ofKind("gate", early, late)).toEqual(ofKind("gate", late, early));
  });

  it("takes what a planner took for granted for a lead after a park, after a review that sent the work back and after a climb of the ladder, and after nothing else", () => {
    const after = (stream: string, then: unknown) =>
      historyOfBodies(stream, [
        [SINCE, planned([`${stream} is small.`])],
        [SINCE + 10, then],
      ]);

    expect(
      ofKind(
        "assumed",
        after("clean", refused("tests")),
        after("stopped", parked("No.")),
        after("read", rejected("a.ts")),
        after("saved", rescued),
        after("asked", {
          type: "DiagnosisStarted",
          step: 0,
          feedback: { kind: "run_failed", why: "It gave up." },
          route: { runtime: "fake" },
        }),
      ),
    ).toEqual([
      "assumed: asked: asked is small. » its planner took this for granted",
      "assumed: read: read is small. » its planner took this for granted",
      "assumed: saved: saved is small. » its planner took this for granted",
      "assumed: stopped: stopped is small. » its planner took this for granted",
    ]);
  });
});

describe("the order of the facts of a kind", () => {
  const runs = (stream: string, times: number) =>
    historyOfBodies(stream, [
      [SINCE, planned()],
      ...Array.from({ length: times }, (_, index): [number, unknown] => [SINCE + index, failed]),
    ]);
  const changedItsMind = (stream: string, gate: string) =>
    historyOfBodies(stream, [
      [SINCE, opened],
      [SINCE + 1, { type: "GatesAskedAgain", purpose: "step", gate, detail: "late" }],
      [SINCE + 2, { type: "GatesPassed", purpose: "step" }],
    ]);

  it("puts the stream that took the most sessions first, whatever its name", () => {
    expect(ofKind("long", runs("a", 4), runs("z", 6), runs("m", 5)).map((fact) => fact.slice(0, 25))).toEqual(
      ["long: z » took 6 sessions", "long: m » took 5 sessions", "long: a » took 4 sessions"],
    );
  });

  it("puts the gate that changed its mind the most first, among the gates that refused as often", () => {
    const histories = [
      changedItsMind("one", "zeta"),
      changedItsMind("two", "zeta"),
      changedItsMind("one-more", "alpha"),
    ];
    expect(factsOf(...histories).slice(0, 2)).toEqual([
      "flaky: zeta » refused work 2 times in 2 streams, and passed when asked again on the same work",
      "flaky: alpha » refused work 1 time in 1 stream, and passed when asked again on the same work",
    ]);
  });
});
