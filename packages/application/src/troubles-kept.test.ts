import { InstantSchema, MS_PER_DAY, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { WorkStore } from "./ports.ts";
import { handClock } from "./testing/clocks.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { TEST_POLICY } from "./testing/projects.ts";
import { RecordedTroubles } from "./testing/troubles.ts";
import type { Troubles } from "./troubles.ts";
import { openTroubles, recordTelling, troublesStillOpenAmong } from "./troubles-kept.ts";

const MAP = "the map of the project shop";
const QUOTA = "the quota of claude";
const at = (ms: number) => InstantSchema.parse(ms);
const TWO_DAYS = PolicySchema.parse({ ...TEST_POLICY, troubles: { forgetAfterDays: 2 } });

function keeper(store: WorkStore = new MemoryStore()) {
  const clock = handClock(0);
  return { store, clock, policy: TWO_DAYS, troubles: new RecordedTroubles() };
}

const kept = (store: WorkStore) => store.transaction((tx) => tx.troublesOldestFirst());

describe("a telling that is recorded", () => {
  it("is kept with what it is about, its words, and when it was told first and last", async () => {
    const app = keeper();
    app.clock.advance(10);
    await recordTelling(app, MAP, ["No git.", "No disk."]);
    app.clock.advance(5);
    await recordTelling(app, MAP, ["No disk."]);
    await recordTelling(app, QUOTA, ["Not signed in."]);

    expect(await kept(app.store)).toEqual([
      { about: MAP, words: "No disk.", firstTold: at(10), lastTold: at(15) },
      { about: QUOTA, words: "Not signed in.", firstTold: at(15), lastTold: at(15) },
    ]);
  });

  it("with nothing wrong ends every trouble of its thing, and no other", async () => {
    const app = keeper();
    await recordTelling(app, MAP, ["No git."]);
    await recordTelling(app, QUOTA, ["Not signed in."]);
    await recordTelling(app, MAP, []);
    expect((await openTroubles(app)).map((trouble) => trouble.about)).toEqual([QUOTA]);
  });

  it("forgets, in the same transaction, every trouble told no more for the days of the policy", async () => {
    const app = keeper();
    await recordTelling(app, QUOTA, ["Not signed in."]);
    app.clock.advance(2 * MS_PER_DAY - 1);
    await recordTelling(app, MAP, ["No git."]);
    expect(await kept(app.store)).toHaveLength(2);

    app.clock.advance(1);
    await recordTelling(app, MAP, ["No git."]);
    expect(await kept(app.store)).toEqual([
      { about: MAP, words: "No git.", firstTold: at(2 * MS_PER_DAY - 1), lastTold: at(2 * MS_PER_DAY) },
    ]);
  });

  it("starts again a trouble that was over because the days passed, though the store still kept it", async () => {
    const app = keeper();
    await recordTelling(app, QUOTA, ["Not signed in.", "No network."]);
    app.clock.advance(2 * MS_PER_DAY);
    expect(await openTroubles(app)).toEqual([]);
    expect(await kept(app.store)).toHaveLength(2);

    await recordTelling(app, QUOTA, ["Not signed in."]);
    expect(await openTroubles(app)).toEqual([
      { about: QUOTA, words: "Not signed in.", firstTold: at(2 * MS_PER_DAY), lastTold: at(2 * MS_PER_DAY) },
    ]);
    app.clock.advance(2 * MS_PER_DAY - 1);
    await recordTelling(app, QUOTA, ["Not signed in."]);
    expect((await openTroubles(app)).map(({ firstTold }) => firstTold)).toEqual([2 * MS_PER_DAY]);
  });

  it("keeps nothing of a telling whose transaction failed, nor forgets anything", async () => {
    const store = new MemoryStore();
    const app = keeper(store);
    await recordTelling(app, QUOTA, ["Not signed in."]);
    app.clock.advance(3 * MS_PER_DAY);
    const before = await kept(store);
    const failing: WorkStore = {
      transaction: (work) =>
        store.transaction(async (tx) => {
          await work(tx);
          throw new Error("The disk is full.");
        }),
      close: () => store.close(),
    };
    await expect(recordTelling({ ...app, store: failing }, MAP, ["No git."])).rejects.toThrow(
      "The disk is full.",
    );
    expect(await kept(store)).toEqual(before);
  });

  it("repeated, keeps the same troubles as once", async () => {
    const app = keeper();
    await recordTelling(app, QUOTA, ["Not signed in."]);
    app.clock.advance(3 * MS_PER_DAY);
    await recordTelling(app, MAP, ["No git.", "No disk."]);
    const once = await kept(app.store);
    await recordTelling(app, MAP, ["No git.", "No disk."]);
    expect(await kept(app.store)).toEqual(once);

    await recordTelling(app, MAP, []);
    await recordTelling(app, MAP, []);
    expect(await kept(app.store)).toEqual([]);
  });
});

describe("the open troubles", () => {
  it("are none while nothing was told", async () => {
    expect(await openTroubles(keeper())).toEqual([]);
  });

  it("are given the one told first first, in the words they were told in", async () => {
    const app = keeper();
    await recordTelling(app, QUOTA, ["Not signed in."]);
    app.clock.advance(1);
    await recordTelling(app, MAP, ["No git."]);
    app.clock.advance(1);
    await recordTelling(app, QUOTA, ["Not signed in."]);
    expect(await openTroubles(app)).toEqual([
      { about: QUOTA, words: "Not signed in.", firstTold: at(0), lastTold: at(2) },
      { about: MAP, words: "No git.", firstTold: at(1), lastTold: at(1) },
    ]);
  });

  it("are read only once what was told before is recorded", async () => {
    const app = keeper();
    await recordTelling(app, QUOTA, ["Not signed in."]);
    const troubles: Troubles = { tell: () => {}, everyTellingKept: () => recordTelling(app, QUOTA, []) };
    expect(await openTroubles({ ...app, troubles })).toEqual([]);
  });

  it("leave out one that the days of the policy passed over, though the store still keeps it", async () => {
    const app = keeper();
    await recordTelling(app, QUOTA, ["Not signed in."]);
    app.clock.advance(2 * MS_PER_DAY - 1);
    expect(await openTroubles(app)).toHaveLength(1);
    app.clock.advance(1);
    expect(await openTroubles(app)).toEqual([]);
    expect(await kept(app.store)).toHaveLength(1);
  });

  it("are still there when a process starts again over the same store", async () => {
    const store = new MemoryStore();
    await recordTelling(keeper(store), MAP, ["No git."]);
    expect(await openTroubles(keeper(store))).toEqual([
      { about: MAP, words: "No git.", firstTold: at(0), lastTold: at(0) },
    ]);
  });
});

describe("the troubles that are open among those read", () => {
  it("are the ones that the store answers as open, in the order they were read", async () => {
    const app = keeper();
    await recordTelling(app, QUOTA, ["Not signed in."]);
    app.clock.advance(MS_PER_DAY);
    await recordTelling(app, MAP, ["No git."]);
    app.clock.advance(MS_PER_DAY);

    const read = await kept(app.store);
    expect(troublesStillOpenAmong(read, app)).toEqual(await openTroubles(app));
    expect(troublesStillOpenAmong(read, app).map(({ about }) => about)).toEqual([MAP]);
    expect(troublesStillOpenAmong([...read].reverse(), { ...app, clock: handClock(0) })).toEqual(
      [...read].reverse(),
    );
  });
});
