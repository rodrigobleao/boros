import { ActorSchema, InstantSchema, MS_PER_MINUTE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../../ports.ts";
import { parked } from "../../testing/stored.ts";
import { type ShapeOfStream, streamOfShape, WEEK_SINCE, WEEK_UNTIL } from "../../testing/weekly-readings.ts";
import { chooseStreamsOfWeek } from "../week-choice.ts";
import { tabulateWeek } from "../week-table.ts";
import { MAX_TABLE_OF_WEEK_CHARS, tellStreamsOfWeek } from "../week-told.ts";

const DAYS = { since: InstantSchema.parse(WEEK_SINCE), until: InstantSchema.parse(WEEK_UNTIL) };
const CANCELLED = parked("Not wanted.", "cancelled");

const chosenOf = (histories: StoredEvent[][]) => chooseStreamsOfWeek(tabulateWeek(histories, DAYS).streams);

function namesChosenOf(shapes: Readonly<Record<string, ShapeOfStream>>) {
  const { wentWorst, wentWell, others } = chosenOf(
    Object.entries(shapes).map(([name, shape]) => streamOfShape(name, shape)),
  );
  const nameEach = (streams: typeof others) => streams.map(({ stream }) => stream);
  return { worst: nameEach(wentWorst), well: nameEach(wentWell), others: nameEach(others) };
}

const cost = (costMicroUsd: number, more: ShapeOfStream = {}): ShapeOfStream => ({ costMicroUsd, ...more });
const costAgain = (costMicroUsd: number, more: ShapeOfStream = {}) =>
  cost(costMicroUsd, { retried: true, ...more });

describe("the streams of a week that are read", () => {
  it("are the five the farthest over the middle and the two at the first try the farthest under it", () => {
    const shapes = {
      a: cost(10),
      b: cost(20),
      c: cost(100),
      d: cost(100),
      e: costAgain(100),
      f: costAgain(150),
      g: costAgain(300),
      h: costAgain(700),
      i: costAgain(900),
      j: cost(800),
    };
    expect(namesChosenOf(shapes)).toEqual({
      worst: ["i", "j", "h", "g", "f"],
      well: ["a", "b"],
      others: ["c", "d", "e"],
    });
  });

  it("are compared with those of as many steps alone, so that long work is not the worst for being long", () => {
    const { wentWorst } = chosenOf([
      streamOfShape("long", { steps: 3, costMicroUsd: 900 }),
      streamOfShape("longer", { steps: 3, costMicroUsd: 1_100 }),
      streamOfShape("short", costAgain(10)),
      streamOfShape("dear", costAgain(50)),
      streamOfShape("cheap", costAgain(10)),
    ]);
    expect(wentWorst.map(({ stream, timesTheMiddle }) => [stream, timesTheMiddle])).toEqual([
      ["dear", 5],
      ["cheap", 1],
      ["short", 1],
    ]);
  });

  it("are judged by the larger of what they cost and the time they took, waits too", () => {
    const { wentWorst } = chosenOf([
      streamOfShape("slow", costAgain(10, { minutes: 40 })),
      streamOfShape("dear", costAgain(30, { minutes: 10 })),
      streamOfShape("usual", costAgain(10, { minutes: 10 })),
      streamOfShape("other", costAgain(10, { minutes: 10 })),
      streamOfShape(
        "waited",
        costAgain(10, { minutes: 1, openedAt: WEEK_UNTIL - 50 * MS_PER_MINUTE, ending: [] }),
      ),
    ]);
    expect(wentWorst.map(({ stream, timesTheMiddle }) => [stream, timesTheMiddle])).toEqual([
      ["waited", 5],
      ["slow", 4],
      ["dear", 3],
      ["other", 1],
      ["usual", 1],
    ]);
  });

  it("count each time that a person had to act as once more the middle", () => {
    const cancelled = streamOfShape("cancelled", costAgain(10, { ending: [CANCELLED] })).map((event) => ({
      ...event,
      meta: { ...event.meta, actor: ActorSchema.parse({ kind: "person", id: "ana" }) },
    }));
    const { wentWorst } = chosenOf([
      cancelled,
      streamOfShape("dearer", costAgain(15)),
      streamOfShape("usual", costAgain(10)),
    ]);
    expect(wentWorst.map(({ stream, personActs }) => [stream, personActs])).toEqual([
      ["cancelled", 1],
      ["dearer", 0],
      ["usual", 0],
    ]);
  });

  it("are told apart, when they went as badly or as well, by their cost and then by their name", () => {
    const pair = (steps: number, costMicroUsd: number, retried: boolean) => ({
      steps,
      costMicroUsd,
      retried,
    });
    const { worst } = namesChosenOf({
      z: pair(1, 10, true),
      y: pair(1, 10, true),
      x: pair(2, 90, true),
      w: pair(3, 50, true),
    });
    expect(worst).toEqual(["x", "w", "y", "z"]);
    const { well } = namesChosenOf({ z: pair(2, 90, false), y: pair(1, 10, false), x: pair(3, 10, false) });
    expect(well).toEqual(["x", "y"]);
  });

  const base = chosenOf([streamOfShape("base", { retried: true })]).wentWorst;
  const at = (name: string, times: number, more: object = {}) =>
    base.map((stream) => ({
      ...stream,
      stream: StreamIdSchema.parse(name),
      costMicroUsd: times * 100,
      workedMs: times * 100,
      ...more,
    }));

  it("are, beyond those, the farthest from the middle first, over it or under it, and by what a person did", () => {
    const { others } = chooseStreamsOfWeek([
      ...["one", "two", "three", "four", "five"].flatMap((name) => at(name, 9)),
      ...at("near", 3),
      ...at("acted", 3, { personActs: 0.5 }),
      ...at("under", 1),
      ...at("over", 4),
      ...at("least", 0.5),
      ...at("also-over", 4),
    ]);
    expect(others.map(({ stream, timesTheMiddle }) => [stream, timesTheMiddle])).toEqual([
      ["least", 0.125],
      ["under", 0.25],
      ["acted", 0.75],
      ["near", 0.75],
      ["also-over", 1],
      ["over", 1],
    ]);
  });

  it("went well by how far under the middle they are, whatever they cost", () => {
    const { wentWell } = chooseStreamsOfWeek([
      ...at("cheap", 0.9, { isMergedAtFirstTry: true }),
      ...["one", "two"].flatMap((name) => at(name, 1)),
      ...at("dear", 5, { isMergedAtFirstTry: true, steps: 2 }),
      ...["three", "four"].flatMap((name) => at(name, 10, { steps: 2 })),
    ]);
    expect(wentWell.map(({ stream, timesTheMiddle }) => [stream, timesTheMiddle])).toEqual([
      ["dear", 0.5],
      ["cheap", 0.9],
    ]);
  });

  it("went well only with a change that is not empty, in the trunk, at the first try", () => {
    const chosen = namesChosenOf({
      empty: cost(1, { files: 0 }),
      again: costAgain(2),
      open: cost(3, { ending: [] }),
      good: cost(4),
    });
    expect(chosen.well).toEqual(["good"]);
    expect(new Set(chosen.worst)).toEqual(new Set(["empty", "again", "open"]));
  });

  it("are all there are when they are fewer than seven, each once", () => {
    const four = { a: cost(10), b: cost(20), c: cost(30), d: costAgain(40) };
    expect(namesChosenOf(four)).toEqual({ worst: ["d", "c"], well: ["a", "b"], others: [] });
    expect(namesChosenOf({ a: cost(10) })).toEqual({ worst: [], well: ["a"], others: [] });
    expect(namesChosenOf({})).toEqual({ worst: [], well: [], others: [] });
  });

  it("are at the middle when nothing of theirs has a cost or took time", () => {
    const { wentWorst } = chosenOf([
      streamOfShape("free", costAgain(0, { minutes: 0 })),
      streamOfShape("paid", costAgain(5, { minutes: 0 })),
      streamOfShape("none", costAgain(0, { minutes: 0 })),
    ]);
    expect(wentWorst.map(({ timesTheMiddle }) => timesTheMiddle)).toEqual([1, 1, 1]);
  });
});

describe("the table of the streams as it is told", () => {
  const linesOf = (histories: StoredEvent[][]) =>
    tellStreamsOfWeek(chosenOf(histories)).text.split("\n").slice(1);

  it("has a line for each stream, with every number under its heading", () => {
    const shape = { openedAt: WEEK_SINCE + 1, minutes: 1, costMicroUsd: 70, intent: "Sell it" };
    const forecast = { forecastMicroUsd: 90 };
    expect(
      linesOf([
        streamOfShape("maps", { ...shape, ...forecast, retried: true }),
        streamOfShape("books", { ...shape, ending: [CANCELLED] }),
      ]),
    ).toEqual([
      "stream | where it stands | steps | tier | worked ms | waited ms, for what | sessions | attempts | refusals by gate | reviews | clashes with the trunk | a person acted | cost | forecast | characters of the request | times the middle",
      "books | parked as cancelled | 1 | T1 | 60000 | none | 1 | 1 | none | 0 | 0 | 0 | 70 | none | 7 | 1.00",
      "maps | merged | 1 | T1 | 60000 | none | 2 | 2 | tests 1 | 0 | 0 | 0 | 70 | 90 | 7 | 1.00",
    ]);
  });

  it("says a wait with what it was for, a tier that is not known, and a cost that is not whole", () => {
    const openedAt = WEEK_UNTIL - 5 * MS_PER_MINUTE;
    const waiting = streamOfShape("books", { openedAt, minutes: 2, costMicroUsd: 70 }).slice(0, 3);
    const [plan, run, end] = waiting;
    const body = end?.body.type === "RunSucceeded" ? end.body : undefined;
    const unknown =
      end && body ? [{ ...end, body: { ...body, usage: { ...body.usage, notKnown: true as const } } }] : [];
    const later = run
      ? [{ ...run, meta: { ...run.meta, occurredAt: InstantSchema.parse(openedAt + 1_000) } }]
      : [];
    const [, line] = linesOf([[...(plan ? [plan] : []), ...later, ...unknown]]);
    expect(line).toBe(
      "books | verifying | 1 | none | 299000 | 1000: its turn to start 1000 | 1 | 1 | none | 0 | 0 | 0 | at least 70 | none | 14 | 1.00",
    );
  });

  it("says how many times each gate refused a stream", () => {
    const { wentWorst } = chosenOf([streamOfShape("books", { retried: true })]);
    const refused = wentWorst.map((stream) => ({ ...stream, refusals: { tests: 2, lint: 1 } }));
    const { text } = tellStreamsOfWeek({ wentWorst: refused, wentWell: [], others: [] });
    expect(text.split("\n").at(-1)).toContain(" | tests 2, lint 1 | ");
  });

  it("leaves out the ones nearest to the middle, and counts them, when they do not all fit", () => {
    const count = 500;
    const streams = Array.from({ length: count }, (_, index) =>
      streamOfShape(`stream-${`${index}`.padStart(3, "0")}`, costAgain(1_000 + index)),
    );
    const { streams: told, text } = tellStreamsOfWeek(chosenOf(streams));
    const lines = text.split("\n");
    const leftOut = count - told.length;
    expect(leftOut).toBeGreaterThan(0);
    expect(lines.at(-1)).toBe(
      `${leftOut} more streams left out, the nearest to the middle, for these to fit.`,
    );
    const rows = lines.slice(2, -1);
    expect(rows.join("\n").length).toBeLessThanOrEqual(MAX_TABLE_OF_WEEK_CHARS);
    expect(rows.map((row) => row.split(" | ")[0])).toEqual(told);
    const middle = (count - 1) / 2;
    const distances = streams
      .map((_, index) => index)
      .filter((index) => !told.some((name) => name === `stream-${`${index}`.padStart(3, "0")}`))
      .map((index) => Math.abs(index - middle));
    expect(Math.max(...distances)).toBeLessThan(leftOut);
  });
});
