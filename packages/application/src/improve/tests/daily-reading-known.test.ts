import { MS_PER_DAY, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../../ports.ts";
import { FEWEST_USUAL_SESSIONS } from "../../reports/signals-of-costs.ts";
import { MAX_CAUSE_CHARS } from "../../reports/signals-of-parks.ts";
import {
  DISK_FULL,
  finding,
  HOUR_MS,
  parkedStream,
  projectToRead,
  SINCE_READ,
  UNTIL_READ,
} from "../../testing/daily-readings.ts";
import { historyToldBy } from "../../testing/signals.ts";
import { failed, opened, parked, planned, refused } from "../../testing/stored.ts";
import { DAYS_A_CAUSE_STAYS_KNOWN } from "../reading-signals.ts";

type Findings = readonly unknown[];

async function readDayAndLaterOne(
  first: StoredEvent[][],
  later: StoredEvent[][],
  findings: Findings = [finding()],
  daysLater = 1,
) {
  const project = await projectToRead(first, findings);
  expect(await project.read()).toEqual({ problems: [] });
  for (let day = 1; day < daysLater; day += 1) {
    project.clock.advance(MS_PER_DAY);
    await project.read();
  }
  await project.tell(...later);
  project.clock.advance(MS_PER_DAY);
  await project.read();
  const last = (await project.looks()).at(-1)?.reading;
  return { runs: project.asked().length, last, opening: project.asked().at(-1)?.brief.opening };
}

const laterPark = (name: string, detail = DISK_FULL, reason = "effect_failed", daysLater = 1) =>
  parkedStream(name, UNTIL_READ + (daysLater - 1) * MS_PER_DAY + 2 * HOUR_MS, detail, reason);

const refusedIn = (streams: readonly string[], path: string, instant: number) =>
  streams.map((name) =>
    historyToldBy(name, [
      [instant, planned()],
      [instant, { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } }],
      [instant + 1, refused("tests", `FAIL ${path}`)],
    ]),
  );

describe("a signal of a cause that a reading of the days before found", () => {
  it("asks no agent when there is no other, and is counted in the quiet reading", async () => {
    const { runs, last } = await readDayAndLaterOne([parkedStream("books")], [laterPark("maps")]);
    expect(runs).toBe(1);
    expect(last).toEqual({
      kind: "quiet",
      since: UNTIL_READ,
      until: UNTIL_READ + MS_PER_DAY,
      known: 1,
    });
  });

  it("is left out of the brief beside a new one, and counted", async () => {
    const away = "The remote of the project is away.";
    const { runs, last, opening } = await readDayAndLaterOne(
      [parkedStream("books")],
      [laterPark("maps"), laterPark("table", away)],
    );
    expect(runs).toBe(2);
    expect(last).toMatchObject({ kind: "read", known: 1, signals: [{ firstWords: away }] });
    expect(opening).toContain("The stream table.");
    expect(opening).not.toContain("The stream maps.");
    expect(opening).not.toContain("S2:");
  });

  it("is known when its words differ in ids and numbers alone, and when a person waited over it", async () => {
    const words = (name: string, tries: number) => `The push of ${name} failed after ${tries} tries.`;
    const first = [parkedStream("books", undefined, words("books", 3))];
    const findings = [finding({ quote: words("books", 3) })];
    const taken = historyToldBy("maps", [
      [UNTIL_READ + 1, opened],
      [UNTIL_READ + 2, { type: "StreamParked", reason: "effect_failed", detail: words("maps", 41) }, "boros"],
      [UNTIL_READ + 2 + HOUR_MS, { type: "StreamResumed" }],
    ]);
    const { last } = await readDayAndLaterOne(first, [taken], findings);
    expect(last).toMatchObject({ kind: "quiet", known: 2 });
  });

  it("is known also when its words are longer than a signal tells and hold other numbers", async () => {
    const words = (tries: number) => `It gave up after ${tries} tries. ${"x".repeat(2 * MAX_CAUSE_CHARS)}`;
    const { last } = await readDayAndLaterOne(
      [parkedStream("books", undefined, words(3))],
      [laterPark("maps", words(1_234_567))],
      [finding({ quote: "It gave up after 3 tries." })],
    );
    expect(last).toMatchObject({ kind: "quiet", known: 1 });
  });

  it.each([
    ["words", laterPark("maps", "The remote of the project is away.")],
    ["reason", laterPark("maps", DISK_FULL, "could_not_run")],
  ])("is new when its %s are others", async (_what, park) => {
    const { runs, last } = await readDayAndLaterOne([parkedStream("books")], [park]);
    expect(runs).toBe(2);
    expect(last).toMatchObject({ kind: "read", known: 0 });
  });

  it.each([
    ["reason", DISK_FULL, "could_not_run"],
    ["words", "The remote of the project is away.", "effect_failed"],
  ])("is told apart from one of the same stream that has other %s", async (_what, detail, reason) => {
    const parkedTwice = historyToldBy("maps", [
      [UNTIL_READ + 1, opened],
      [UNTIL_READ + 2, parked(DISK_FULL, "effect_failed"), "boros"],
      [UNTIL_READ + 3, { type: "StreamResumed" }, "boros"],
      [UNTIL_READ + 4, parked(detail, reason), "boros"],
    ]);
    const { last } = await readDayAndLaterOne([parkedStream("books")], [parkedTwice]);
    expect(last).toMatchObject({ kind: "read", known: 1, signals: [{ reason, firstWords: detail }] });
  });

  it.each([
    ["found then", ["books", "table"], ["maps"]],
    ["that is new", ["books"], ["maps", "table"]],
  ])("is known when a stream of the one %s was parked for what another says", async (_which, then, now) => {
    const pushFailed = (name = "") => `The push of ${name} failed.`;
    const { last } = await readDayAndLaterOne(
      then.map((name) => parkedStream(name, undefined, pushFailed(then[0]))),
      now.map((name) => laterPark(name, pushFailed(now[0]))),
      [finding({ quote: pushFailed(then[0]) })],
    );
    expect(last).toMatchObject({ kind: "quiet", known: 1 });
  });

  it("is new when the reading before told of it and no finding rested on it", async () => {
    const { runs } = await readDayAndLaterOne([parkedStream("books")], [laterPark("maps")], []);
    expect(runs).toBe(2);
  });

  it("stays known for the days there are, and is new again after them", async () => {
    expect(DAYS_A_CAUSE_STAYS_KNOWN).toBe(7);
    const readAgainAfter = (days: number) =>
      readDayAndLaterOne(
        [parkedStream("books")],
        [laterPark("maps", DISK_FULL, "effect_failed", days)],
        [finding()],
        days,
      );
    expect((await readAgainAfter(DAYS_A_CAUSE_STAYS_KNOWN)).last).toMatchObject({ kind: "quiet", known: 1 });
    expect((await readAgainAfter(DAYS_A_CAUSE_STAYS_KNOWN + 1)).last).toMatchObject({
      kind: "read",
      known: 0,
    });
  });
});

describe("a test file that a reading of the days before found refused", () => {
  const PRICES = "src/prices.test.ts";
  const first = refusedIn(["one", "two", "three"], PRICES, SINCE_READ + HOUR_MS);
  const later = (path: string) => refusedIn(["four", "five", "six"], path, UNTIL_READ + HOUR_MS);
  const findings = [finding({ quote: `FAIL ${PRICES}` })];
  it("is known when it is the same file, and new when it is another", async () => {
    expect((await readDayAndLaterOne(first, later(PRICES), findings)).last).toMatchObject({
      kind: "quiet",
      known: 1,
    });
    expect((await readDayAndLaterOne(first, later("src/maps.test.ts"), findings)).last).toMatchObject({
      kind: "read",
      known: 0,
      signals: [{ kind: "refused_test_file", path: "src/maps.test.ts" }],
    });
  });

  it("makes no park known, and a park makes no test file known", async () => {
    const park = [laterPark("maps", PRICES)];
    expect((await readDayAndLaterOne(first, park, findings)).last).toMatchObject({ known: 0 });
    expect((await readDayAndLaterOne([parkedStream("books")], later(PRICES))).last).toMatchObject({
      known: 0,
    });
  });
});

describe("a costly session", () => {
  const session = (costMicroUsd: number) => ({
    ...failed,
    usage: { ...NO_USAGE, costMicroUsd, durationMs: 60_000, turns: 1 },
  });
  const usual = Array.from({ length: FEWEST_USUAL_SESSIONS }, (_, index) =>
    historyToldBy(`usual-${index}`, [
      [SINCE_READ - HOUR_MS, opened],
      [SINCE_READ - HOUR_MS, session(10_000)],
    ]),
  );
  const costly = (name: string, instant: number) =>
    historyToldBy(name, [
      [instant, opened],
      [instant, session(3_000_000)],
      [instant, { type: "StreamParked", reason: "cancelled", detail: DISK_FULL }],
    ]);

  it("is never known, whatever a reading found of another", async () => {
    const { runs, last } = await readDayAndLaterOne(
      [...usual, costly("books", SINCE_READ + 1)],
      [costly("maps", UNTIL_READ + 1)],
    );
    expect(runs).toBe(2);
    expect(last).toMatchObject({ kind: "read", known: 0, signals: [{ kind: "costly_session" }] });
  });
});
