import { MS_PER_DAY, MS_PER_MINUTE, MS_PER_SECOND, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { historyToldBy, SINCE, signalsOfKind, UNTIL } from "../../testing/signals.ts";
import { opened, parked, planned } from "../../testing/stored.ts";
import {
  DAYS_OF_THE_USUAL_COST,
  FEWEST_USUAL_SESSIONS,
  LEAST_COST_TOLD_MICRO_USD,
  SHORTEST_USUAL_SESSION_MS,
  TIMES_THE_USUAL_COST,
} from "../signals-of-costs.ts";

const USUAL_A_MINUTE = 100_000;
const TWO_MINUTES_MS = 2 * MS_PER_MINUTE;
const FIRST_USUAL_INSTANT = SINCE - DAYS_OF_THE_USUAL_COST * MS_PER_DAY;

const ran = (costMicroUsd: number, durationMs: number, more: object = {}) => ({
  type: "RunSucceeded",
  step: 0,
  attempt: 1,
  summary: "done",
  usage: { ...NO_USAGE, costMicroUsd, durationMs, ...more },
});

const usualSessions = (count: number, instant = SINCE - 1) =>
  historyToldBy(
    "usual",
    Array.from({ length: count }, () => [instant, ran(USUAL_A_MINUTE, MS_PER_MINUTE)] as const),
  );

const costlyIn = (...histories: ReturnType<typeof historyToldBy>[]) =>
  signalsOfKind("costly_session", histories);

const afterUsualOnes = (body: unknown, instant = SINCE) =>
  costlyIn(usualSessions(FEWEST_USUAL_SESSIONS), historyToldBy("books", [[instant, body]]));

const costly = (costMicroUsd: number, durationMs: number, microUsdPerMinute: number, told: object = {}) => ({
  kind: "costly_session",
  streams: { count: 1, named: ["books"] },
  costMicroUsd,
  durationMs,
  microUsdPerMinute,
  usualMicroUsdPerMinute: USUAL_A_MINUTE,
  at: SINCE,
  ...told,
});

describe("a session that cost far more a minute than usual", () => {
  it("has the limits that its owner was told", () => {
    expect(LEAST_COST_TOLD_MICRO_USD).toBe(1_000_000);
    expect(TIMES_THE_USUAL_COST).toBe(5);
    expect(DAYS_OF_THE_USUAL_COST).toBe(7);
    expect(SHORTEST_USUAL_SESSION_MS).toBe(30_000);
    expect(FEWEST_USUAL_SESSIONS).toBe(20);
  });

  it("is told with what it cost, how long it took and what is usual", () => {
    expect(afterUsualOnes(ran(3_000_000, TWO_MINUTES_MS))).toStrictEqual([
      costly(3_000_000, TWO_MINUTES_MS, 1_500_000),
    ]);
  });

  it("cost a dollar at least", () => {
    expect(afterUsualOnes(ran(LEAST_COST_TOLD_MICRO_USD - 1, MS_PER_MINUTE))).toEqual([]);
    expect(afterUsualOnes(ran(LEAST_COST_TOLD_MICRO_USD, MS_PER_MINUTE))).toStrictEqual([
      costly(1_000_000, MS_PER_MINUTE, 1_000_000),
    ]);
  });

  it("cost more than so many times the usual a minute, and not exactly that", () => {
    const atTheLimit = USUAL_A_MINUTE * TIMES_THE_USUAL_COST * 2;
    expect(afterUsualOnes(ran(atTheLimit, TWO_MINUTES_MS))).toEqual([]);
    expect(afterUsualOnes(ran(atTheLimit + 2, TWO_MINUTES_MS))).toHaveLength(1);
  });

  it("ended inside the days, at either end of them and not a millisecond outside", () => {
    const body = ran(3_000_000, TWO_MINUTES_MS);
    for (const at of [SINCE, UNTIL]) expect(afterUsualOnes(body, at)).toMatchObject([{ at }]);
    for (const at of [SINCE - 1, UNTIL + 1]) expect(afterUsualOnes(body, at)).toEqual([]);
  });

  it("is judged as one of a second when it took less", () => {
    for (const durationMs of [0, MS_PER_SECOND - 1, MS_PER_SECOND]) {
      expect(afterUsualOnes(ran(2_000_000, durationMs))).toStrictEqual([
        costly(2_000_000, durationMs, 120_000_000),
      ]);
    }
    expect(afterUsualOnes(ran(2_000_000, 2 * MS_PER_SECOND))).toStrictEqual([
      costly(2_000_000, 2 * MS_PER_SECOND, 60_000_000),
    ]);
  });

  it("comes first when it cost the most, whatever it cost a minute", () => {
    const books = historyToldBy("books", [
      [SINCE, ran(2_000_000, MS_PER_MINUTE)],
      [SINCE + 1, ran(4_000_000, 3 * MS_PER_MINUTE)],
      [SINCE + 2, ran(3_000_000, MS_PER_MINUTE)],
    ]);
    expect(costlyIn(usualSessions(FEWEST_USUAL_SESSIONS), books)).toMatchObject([
      { costMicroUsd: 4_000_000 },
      { costMicroUsd: 3_000_000 },
      { costMicroUsd: 2_000_000 },
    ]);
  });

  it("is told in whole millionths of a dollar", () => {
    const seventySeconds = Array.from(
      { length: FEWEST_USUAL_SESSIONS },
      () => [SINCE - 1, ran(USUAL_A_MINUTE, 70 * MS_PER_SECOND)] as const,
    );
    const books = historyToldBy("books", [[SINCE, ran(1_000_000, 7 * MS_PER_SECOND)]]);
    expect(costlyIn(historyToldBy("usual", seventySeconds), books)).toMatchObject([
      { microUsdPerMinute: 8_571_429, usualMicroUsdPerMinute: 85_714 },
    ]);
  });
});

describe("the usual cost of a session a minute", () => {
  const dear = historyToldBy("books", [[SINCE, ran(3_000_000, TWO_MINUTES_MS)]]);
  const withOneMore = (instant: number, body: unknown) =>
    costlyIn(usualSessions(FEWEST_USUAL_SESSIONS - 1), historyToldBy("more", [[instant, body]]), dear);

  it("is not known with fewer sessions before the days than it takes", () => {
    expect(costlyIn(usualSessions(FEWEST_USUAL_SESSIONS - 1), dear)).toEqual([]);
    expect(costlyIn(usualSessions(FEWEST_USUAL_SESSIONS), dear)).toHaveLength(1);
    expect(costlyIn(dear)).toEqual([]);
  });

  it("is that of the seven days before, and of no session a millisecond outside them", () => {
    const usual = ran(USUAL_A_MINUTE, MS_PER_MINUTE);
    expect(withOneMore(FIRST_USUAL_INSTANT, usual)).toHaveLength(1);
    expect(withOneMore(FIRST_USUAL_INSTANT - 1, usual)).toEqual([]);
    expect(withOneMore(SINCE, usual)).toEqual([]);
  });

  it("counts a session of thirty seconds and none that is shorter", () => {
    expect(withOneMore(SINCE - 1, ran(USUAL_A_MINUTE, SHORTEST_USUAL_SESSION_MS))).toHaveLength(1);
    expect(withOneMore(SINCE - 1, ran(USUAL_A_MINUTE, SHORTEST_USUAL_SESSION_MS - 1))).toEqual([]);
  });

  it("counts no session whose cost was lost, and no event that is not the end of one", () => {
    expect(withOneMore(SINCE - 1, ran(0, MS_PER_MINUTE, { notKnown: true }))).toEqual([]);
    const plannedByNoSession = { ...planned(), usage: undefined };
    for (const body of [opened, planned(), plannedByNoSession, parked("It stopped.")]) {
      expect(withOneMore(SINCE - 1, body)).toEqual([]);
    }
  });

  it("is that of the middle session, which a few dear ones do not move", () => {
    const fewDear = historyToldBy(
      "dear",
      Array.from({ length: 9 }, () => [SINCE - 1, ran(90_000_000, MS_PER_MINUTE)] as const),
    );
    expect(costlyIn(usualSessions(11), fewDear, dear)).toMatchObject([
      { usualMicroUsdPerMinute: USUAL_A_MINUTE },
    ]);
  });
});
