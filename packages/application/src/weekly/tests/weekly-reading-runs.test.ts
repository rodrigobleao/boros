import { MS_PER_DAY, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { WaitGivenUp } from "../../agent/closing.ts";
import { stopStrays } from "../../agent/work.ts";
import type { StoredEvent, WorkStore, WorkTransaction } from "../../ports.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { HOUR_MS } from "../../testing/daily-readings.ts";
import { callsIn, type Death, everyDeath, mortal } from "../../testing/deaths.ts";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import {
  FIRST_RUN_OF_WEEK,
  findingOfWeek,
  streamOfShape,
  WEEK_MS,
  WEEK_SINCE,
  WEEK_UNTIL,
  type WeekRead,
  weekToRead,
} from "../../testing/weekly-readings.ts";
import { takeReadingsDue } from "../readings-due.ts";

const SECOND_RUN = `propose-week-${WEEK_UNTIL}-2`;
const THIRD_RUN = `propose-week-${WEEK_UNTIL}-3`;
const BROKE = { kind: "failed", why: "It broke." };
const ANSWER = { findings: [findingOfWeek()], unexplained: [], trends: [] };
const NOT_READ = { problems: ["The week was not read. It broke."] };
const SPENT = {
  problems: [
    "The week was not read. Its runs ended without the findings that were asked, and nobody is asked again before the next weekly reading.",
  ],
};
const books = () => streamOfShape("books", { retried: true });

function notingLogsRead(store: WorkStore): { store: WorkStore; logsRead: () => number } {
  let logsRead = 0;
  const noting = (tx: WorkTransaction): WorkTransaction =>
    new Proxy(tx, {
      get: (target, name) => {
        const member: unknown = Reflect.get(target, name);
        if (name === "eventsOf") logsRead += 1;
        return typeof member === "function" ? member.bind(target) : member;
      },
    });
  const transaction: WorkStore["transaction"] = (work) => store.transaction((tx) => work(noting(tx)));
  return { store: { transaction, close: () => store.close() }, logsRead: () => logsRead };
}

describe("a week whose runs gave no answer", () => {
  it("is asked about once more and never a third time, and is read with the next one", async () => {
    const { app, read, clock, tell, asked, runs, weeks } = await weekToRead([], BROKE);
    clock.advance(-WEEK_MS);
    await read();
    await tell(books());
    clock.advance(WEEK_MS);
    expect([await read(), await read(), await read(), await read()]).toEqual([
      NOT_READ,
      NOT_READ,
      SPENT,
      SPENT,
    ]);
    expect(asked().map(({ run }) => run.id)).toEqual([FIRST_RUN_OF_WEEK, SECOND_RUN]);
    expect((await runs()).slice(1)).toEqual([
      [FIRST_RUN_OF_WEEK, "failed", undefined],
      [SECOND_RUN, "failed", undefined],
    ]);
    app.world.onPropose = () => ANSWER;
    clock.advance(WEEK_MS);
    expect(await read()).toEqual({ problems: [] });
    expect((await weeks()).slice(1)).toMatchObject([
      { kind: "read", since: WEEK_SINCE, until: WEEK_UNTIL + WEEK_MS, findings: [{ streams: ["books"] }] },
    ]);
  });

  it("reads no log of a stream again once its runs are spent", async () => {
    const { app, project, read } = await weekToRead([books()], BROKE);
    await read();
    const { store, logsRead } = notingLogsRead(app.store);
    await takeReadingsDue({ ...app, store }, project);
    const whileAsking = logsRead();
    expect(whileAsking).toBeGreaterThan(0);
    expect(await takeReadingsDue({ ...app, store }, project)).toEqual(SPENT);
    expect(logsRead()).toBe(whileAsking);
  });

  it("is left for the next one at once when the answer is in no form that was asked", async () => {
    const { read, asked, runs } = await weekToRead([books()], { findings: "none" });
    const { problems } = await read();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(
      /^The reader ended without the findings that were asked\. What was wrong: findings /,
    );
    expect(await read()).toEqual(SPENT);
    expect(asked()).toHaveLength(1);
    expect(await runs()).toEqual([[FIRST_RUN_OF_WEEK, "answered", undefined]]);
  });

  it("goes to the route used while its own is held, and is asked by one run more", async () => {
    const whileHeld = { runtime: "fake", model: "the-stand-in" };
    const propose = { runtime: "fake", model: "the-reader", whileHeld };
    const policy = PolicySchema.parse({ ...TEST_POLICY, routes: { ...TEST_POLICY.routes, propose } });
    const { app, read, clock, asked } = await weekToRead([books()], {}, { policy });
    app.world.onPropose = ({ attempt }) =>
      attempt === 1
        ? { kind: "postponed", why: "Out of quota.", until: WEEK_UNTIL + HOUR_MS, model: "the-reader" }
        : BROKE;
    expect(await read()).toEqual(NOT_READ);
    expect(asked().map(({ run, route }) => [run.id, route.model])).toEqual([
      [FIRST_RUN_OF_WEEK, "the-reader"],
      [SECOND_RUN, "the-stand-in"],
    ]);
    clock.advance(2 * HOUR_MS);
    expect(await read()).toEqual(NOT_READ);
    expect(asked().at(-1)?.run.id).toBe(THIRD_RUN);
    expect(await read()).toEqual(SPENT);
  });

  it("has two runs alone when its runtime put one off and the policy names no other route", async () => {
    const { app, read, asked } = await weekToRead([books()]);
    app.world.onPropose = ({ attempt }) =>
      attempt === 1 ? { kind: "postponed", why: "Out of quota." } : BROKE;
    expect([await read(), await read(), await read()]).toEqual([
      { problems: ["The week was not read. Out of quota."] },
      NOT_READ,
      SPENT,
    ]);
    expect(asked()).toHaveLength(2);
  });
});

describe("a week that cannot be read now", () => {
  it("asks nobody while the disk is short, and is read once there is room", async () => {
    const { app, project, read, asked, runs } = await weekToRead([books()]);
    const disk = { freeBytes: async () => 0 };
    expect(await takeReadingsDue({ ...app, disk }, project)).toEqual({ problems: [] });
    expect(asked()).toEqual([]);
    expect(await runs()).toEqual([]);
    await read();
    expect(asked()).toHaveLength(1);
  });

  it("tells what failed, beside what the daily reading told, and is asked for again", async () => {
    const { app, read, runs } = await weekToRead([books()]);
    app.world.onPropose = () => {
      throw new Error("The run cannot start.");
    };
    expect(await read()).toEqual({ problems: ["The week was not read. The run cannot start."] });
    expect(await runs()).toEqual([]);
  });

  it("tells nothing when boros closes while it waits for the run", async () => {
    const { app, read } = await weekToRead([books()]);
    app.world.onPropose = () => {
      throw new WaitGivenUp();
    };
    await expect(read()).rejects.toThrow(WaitGivenUp);
  });
});

describe("the process dying while a week is read", () => {
  type Reader = Parameters<typeof takeReadingsDue>[0];
  const answersOf = (failsFirst: boolean) => ({
    onPropose: ({ attempt }: { attempt: number }) => (failsFirst && attempt === 1 ? BROKE : ANSWER),
  });
  const readTwice = async (living: Reader, { project }: WeekRead) => {
    await takeReadingsDue(living, project);
    await takeReadingsDue(living, project);
  };

  async function dieWhileReading(death: Death, failsFirst: boolean) {
    const week = await weekToRead([books()]);
    Object.assign(week.app.world, answersOf(failsFirst));
    const dying = mortal(week.app, death);
    await Promise.race([readTwice(dying.app, week), dying.died]);
    await dying.atRest();

    const late: StoredEvent[] = streamOfShape("maps", { openedAt: WEEK_UNTIL + HOUR_MS });
    await week.tell(late);
    week.clock.advance(2 * HOUR_MS);
    const { store, world } = week.app;
    const { project, clock } = week;
    const survivor = testApplication({ store, world, project, clock, ids: sequentialIds("second") });
    expect(await stopStrays(survivor)).toBe(0);
    await readTwice(survivor, week);
    return week;
  }

  it("makes one call outside for a run that answers, and two when the first gives none", async () => {
    const calls = async (failsFirst: boolean) => {
      const week = await weekToRead([books()]);
      Object.assign(week.app.world, answersOf(failsFirst));
      return callsIn(week.app, (living) => readTwice(living, week));
    };
    expect([await calls(false), await calls(true)]).toEqual([1, 2]);
  });

  it.each(everyDeath(1))(
    "at call $atCall, $moment it took effect: the next boros reads the week, once, from one run",
    async (death) => {
      const { asked, weeks } = await dieWhileReading(death, false);
      expect(asked().map(({ run }) => run.id)).toEqual([FIRST_RUN_OF_WEEK]);
      expect(await weeks()).toMatchObject([
        {
          kind: "read",
          since: WEEK_SINCE,
          until: WEEK_UNTIL,
          streams: 1,
          findings: [{ streams: ["books"] }],
        },
      ]);
    },
  );

  it.each(everyDeath(2))(
    "at call $atCall, $moment it took effect, of a round of two runs: each run is asked and recorded once",
    async (death) => {
      const { asked, runs } = await dieWhileReading(death, true);
      expect(asked().map(({ run }) => run.id)).toEqual([FIRST_RUN_OF_WEEK, SECOND_RUN]);
      expect(await runs()).toEqual([
        [FIRST_RUN_OF_WEEK, "failed", undefined],
        [SECOND_RUN, "answered", "read"],
      ]);
    },
  );

  it("leaves nothing to read twice of a week in which nothing happened", async () => {
    const { read, clock, weeks } = await weekToRead([]);
    await read();
    clock.advance(MS_PER_DAY);
    await read();
    expect(await weeks()).toHaveLength(1);
  });
});
