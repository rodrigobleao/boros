import { InstantSchema, MS_PER_DAY, MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../../ports.ts";
import { HOUR_MS } from "../../testing/daily-readings.ts";
import { historyToldBy } from "../../testing/signals.ts";
import { opened, parked, passed, planned, rejected } from "../../testing/stored.ts";
import {
  assessed,
  COMMIT,
  costing,
  enteredTrunk,
  retryAfter,
  runStarted,
  runSucceeded,
  sealed,
  streamOfShape,
  WEEK_MS,
  WEEK_SINCE,
  WEEK_UNTIL,
} from "../../testing/weekly-readings.ts";
import { tabulateWeek } from "../week-table.ts";

const days = (since = WEEK_SINCE, until = WEEK_UNTIL) => ({
  since: InstantSchema.parse(since),
  until: InstantSchema.parse(until),
});
const tableOf = (...histories: StoredEvent[][]) => tabulateWeek(histories, days());
const at = (instant: number, ...bodies: unknown[]) => bodies.map((body) => [instant, body, "boros"] as const);

const NOTHING_COUNTED = {
  streams: 0,
  merged: 0,
  mergedAtFirstTry: 0,
  parked: 0,
  sessions: 0,
  attempts: 0,
  refusals: 0,
  reviews: 0,
  clashes: 0,
  personActs: 0,
  workedMs: 0,
  waitedMs: 0,
  costMicroUsd: 0,
  pastForecast: 0,
};

describe("the line of a stream in the table of a week", () => {
  const during = WEEK_SINCE + HOUR_MS;

  it.each<[string, unknown[], string, string]>([
    ["is not planned yet", [opened], "queued", "queued"],
    ["is at work", [planned(), runStarted()], "running", "running"],
    ["was parked", [planned(), parked("It gave up.")], "parked", "parked as attempts_exhausted"],
    ["was cancelled", [planned(), parked("Not wanted.", "cancelled")], "parked", "parked as cancelled"],
    [
      "was divided",
      [planned(), { type: "StreamDivided", parts: ["books-1", "books-2"] }],
      "divided",
      "divided",
    ],
  ])("says where it stands when it %s", (_what, bodies, status, whereItStands) => {
    const { streams } = tableOf(historyToldBy("books", at(during, ...bodies)));
    expect(streams).toMatchObject([{ stream: "books", status, whereItStands, isMergedAtFirstTry: false }]);
  });

  it.each<[string, object, object]>([
    ["at the first try", {}, { whereItStands: "merged at the first try", isMergedAtFirstTry: true }],
    ["after a retry", { retried: true }, { whereItStands: "merged", isMergedAtFirstTry: false }],
    [
      "with an empty change",
      { files: 0 },
      { whereItStands: "merged at the first try with an empty change", isChangeEmpty: true },
    ],
  ])("says that it entered the trunk %s", (_how, shape, told) => {
    expect(tableOf(streamOfShape("books", shape)).streams).toMatchObject([{ status: "merged", ...told }]);
  });

  it("counts its work whole: tries, refusals by gate, reviews, clashes, what a person did, cost and forecast", () => {
    const retry = retryAfter({ kind: "gate_failed", gate: "tests", detail: "Red." });
    const refusal = (gate: string) => ({ type: "GatesFailed", purpose: "step", gate, detail: "Red." });
    const intent = "Sell twelve books.";
    const forecast = { costMicroUsd: 900, basis: "policy", streams: 0 };
    const reviewed = { ...assessed(), reviewer: { runtime: "fake" }, tier: "T2" };
    const history = historyToldBy("books", [
      ...at(
        during,
        { ...planned(), intent, forecast },
        runStarted(),
        runSucceeded(100),
        refusal("tests"),
        retry,
      ),
      ...at(during, runStarted(0, 2), runSucceeded(200, 0, 2), refusal("tests"), refusal("lint")),
      ...at(during, parked("It gave up.")),
      [during + 5, { type: "StreamResumed" }],
      ...at(during + 5, runStarted(), runSucceeded(300), ...sealed(), reviewed),
      ...at(
        during + 5,
        { ...rejected("src/books.ts"), usage: costing(40) },
        retryAfter({ kind: "conflict" }),
      ),
      ...at(during + 5, runStarted(0, 2), { ...passed, usage: costing(2) }),
    ]);
    expect(tableOf(history).streams).toMatchObject([
      {
        steps: 1,
        tier: "T2",
        sessions: 5,
        attempts: 4,
        refusals: { tests: 2, lint: 1 },
        reviews: 2,
        clashes: 1,
        personActs: 1,
        costMicroUsd: 642,
        isWholeCostKnown: true,
        forecastMicroUsd: 900,
        requestChars: intent.length,
        lastEventAt: during + 5,
      },
    ]);
  });

  it("counts each time that a person took it up again, let it in or stopped it, and none of boros", () => {
    const steps = [{ type: "StreamResumed" }, { type: "StreamAuthorized", head: COMMIT }];
    const stops = [parked("Not wanted.", "cancelled"), { type: "StreamStopping", why: "Wait." }];
    const byPerson = [...steps, ...steps, ...stops, ...steps, ...stops].map(
      (body) => [during, body] as const,
    );
    const told = [...at(during, planned(), ...steps, ...stops), ...byPerson];
    expect(tableOf(historyToldBy("books", told)).streams).toMatchObject([{ personActs: 10 }]);
  });

  it("holds the forecast of its first plan, and no length of a request that is not known", () => {
    const forecastOf = (costMicroUsd: number) => ({
      forecast: { costMicroUsd, basis: "policy", streams: 0 },
    });
    const again = historyToldBy(
      "books",
      at(during, opened, { ...planned(), ...forecastOf(900) }, { ...planned(), ...forecastOf(500) }),
    );
    const unasked = historyToldBy("maps", at(during, runStarted()));
    expect(tableOf(again, unasked).streams).toMatchObject([
      { forecastMicroUsd: 900, requestChars: "Sell books".length },
      { requestChars: 0 },
    ]);
  });

  it("says what it does not know: no tier, no forecast, a cost that is not whole", () => {
    const unknown = { ...runSucceeded(100), usage: { ...costing(100), notKnown: true } };
    const [stream] = tableOf(historyToldBy("books", at(during, planned(), runStarted(), unknown))).streams;
    expect(stream).toMatchObject({ costMicroUsd: 100, isWholeCostKnown: false });
    expect([stream?.tier, stream?.forecastMicroUsd]).toEqual([undefined, undefined]);
  });

  it.each([
    ["the start of the week, which is of the week before", WEEK_SINCE, 0],
    ["the first instant after the start", WEEK_SINCE + 1, 1],
    ["the end of the week, which is of it", WEEK_UNTIL, 1],
    ["the first instant after the end", WEEK_UNTIL + 1, 0],
  ])("is there when something happened at %s", (_when, instant, lines) => {
    expect(tableOf(historyToldBy("books", at(instant, opened))).streams).toHaveLength(lines);
  });

  it.each(["UrgencySaid", "UrgencyTakenBack"])(
    "is not there for a week in which %s was all that happened, which is beside its work",
    (type) => {
      const before = at(WEEK_SINCE - HOUR_MS, opened);
      const { streams, sums } = tableOf(historyToldBy("books", [...before, ...at(during, { type })]));
      expect([streams, sums]).toEqual([[], NOTHING_COUNTED]);
      const [worked] = tableOf(
        historyToldBy("books", [...at(during, opened), ...at(during + 5, { type })]),
      ).streams;
      expect(worked?.lastEventAt).toBe(during);
    },
  );

  it("holds all that a stream did before the week, and nothing of what it did after", () => {
    const openedAt = WEEK_SINCE - 2 * HOUR_MS;
    const { streams, sums } = tableOf(
      historyToldBy("books", [
        ...at(openedAt, planned(), runStarted()),
        ...at(WEEK_SINCE - HOUR_MS, runSucceeded(100), ...sealed(), assessed()),
        ...at(WEEK_SINCE + HOUR_MS, parked("The push failed.", "effect_failed")),
        ...at(WEEK_UNTIL + 1, { type: "StreamResumed" }, enteredTrunk),
      ]),
    );
    expect(streams).toMatchObject([
      { status: "parked", costMicroUsd: 100, sessions: 1, workedMs: HOUR_MS, personActs: 0 },
    ]);
    expect(sums).toEqual({
      ...NOTHING_COUNTED,
      streams: 1,
      parked: 1,
      waitedMs: WEEK_UNTIL - WEEK_SINCE,
    });
  });
});

describe("the sums of a week and of the weeks before it", () => {
  it("add up what happened in each week alone, so that nothing is counted twice", () => {
    const openedAt = WEEK_SINCE - HOUR_MS;
    const { sums, weeksBefore } = tableOf(
      historyToldBy("books", [
        ...at(openedAt, { ...planned(), forecast: { costMicroUsd: 150, basis: "policy", streams: 0 } }),
        ...at(openedAt, runStarted(), runSucceeded(100)),
        ...at(WEEK_SINCE, ...sealed(), assessed()),
        ...at(
          WEEK_SINCE + HOUR_MS,
          retryAfter({ kind: "conflict" }),
          runStarted(0, 2),
          runSucceeded(200, 0, 2),
        ),
        ...at(WEEK_SINCE + HOUR_MS, ...sealed(), assessed(), enteredTrunk),
      ]),
      streamOfShape("maps", { minutes: 10, costMicroUsd: 7, retried: true }),
      streamOfShape("notes", { minutes: 1, costMicroUsd: 5 }),
    );
    expect(sums).toEqual({
      ...NOTHING_COUNTED,
      streams: 3,
      merged: 3,
      mergedAtFirstTry: 1,
      sessions: 4,
      attempts: 4,
      refusals: 1,
      clashes: 1,
      workedMs: 11 * MS_PER_MINUTE,
      waitedMs: HOUR_MS,
      costMicroUsd: 212,
      pastForecast: 1,
    });
    expect(weeksBefore).toEqual([
      {
        days: { since: WEEK_SINCE - WEEK_MS, until: WEEK_SINCE },
        sums: {
          ...NOTHING_COUNTED,
          streams: 1,
          sessions: 1,
          attempts: 1,
          workedMs: HOUR_MS,
          costMicroUsd: 100,
        },
      },
    ]);
  });

  it("count a stream that cost its forecast as within it", () => {
    const costOver = (forecastMicroUsd: number) =>
      tableOf(streamOfShape("books", { costMicroUsd: 100, forecastMicroUsd })).sums.pastForecast;
    expect([costOver(99), costOver(100), costOver(101)]).toEqual([1, 0, 0]);
  });

  const endsBefore = (history: StoredEvent[], since: number, until: number) =>
    tabulateWeek([history], days(since, until)).weeksBefore.map(({ days: before }) => before.until);

  it("are of four weeks at most, the newest first, and of none before the log began", () => {
    const [first, second, third, fourth] = [0, 1, 2, 3].map((week) => WEEK_SINCE - week * WEEK_MS);
    const openedAt = (instant: number) => streamOfShape("books", { openedAt: instant });
    const old = openedAt(WEEK_SINCE - 9 * WEEK_MS);
    expect(endsBefore(old, WEEK_SINCE, WEEK_UNTIL)).toEqual([first, second, third, fourth]);
    expect(endsBefore(openedAt(WEEK_SINCE - WEEK_MS), WEEK_SINCE, WEEK_UNTIL)).toEqual([first, second]);
    expect(endsBefore(openedAt(WEEK_SINCE - WEEK_MS + 1), WEEK_SINCE, WEEK_UNTIL)).toEqual([first]);
    expect(endsBefore(openedAt(WEEK_SINCE + 1), WEEK_SINCE, WEEK_UNTIL)).toEqual([]);
  });

  it("are each as long as the week read, so that two weeks read at once are set beside two", () => {
    const old = streamOfShape("books", { openedAt: WEEK_SINCE - 9 * WEEK_MS });
    const since = WEEK_UNTIL - 2 * WEEK_MS;
    expect(endsBefore(old, since, WEEK_UNTIL)).toEqual([since, since - 2 * WEEK_MS]);
    expect(endsBefore(old, WEEK_SINCE - HOUR_MS, WEEK_UNTIL)).toHaveLength(4);
    expect(endsBefore(old, WEEK_UNTIL - MS_PER_DAY, WEEK_UNTIL)).toHaveLength(4);
  });

  it("begin at the first instant there is when a week before would begin sooner", () => {
    const early = historyToldBy("books", at(MS_PER_DAY, opened));
    const { weeksBefore } = tabulateWeek([early], days(2 * MS_PER_DAY, 2 * MS_PER_DAY + WEEK_MS));
    expect(weeksBefore).toMatchObject([{ days: { since: 0, until: 2 * MS_PER_DAY }, sums: { streams: 1 } }]);
  });
});
