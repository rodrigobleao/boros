import { handClock, TEST_POLICY } from "@boros/application/testing";
import { type KeptTrouble, MS_PER_DAY } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TroublesSaidOnce } from "./troubles.ts";

const QUOTA = "the quota of claude";
const WORK = "the work of this boros";
const DAYS_MS = TEST_POLICY.troubles.forgetAfterDays * MS_PER_DAY;
const START_MS = 1_000;

let store: SqliteStore;
let clock: ReturnType<typeof handClock>;
let said: string[];
let troubles: TroublesSaidOnce;
beforeEach(() => {
  store = new SqliteStore(":memory:");
  clock = handClock(START_MS);
  said = [];
  troubles = new TroublesSaidOnce((words) => said.push(words), { store, clock, policy: TEST_POLICY });
});
afterEach(() => store.close());

async function tellAndReadKeptTroubles(about: string, wrong: readonly string[]): Promise<KeptTrouble[]> {
  troubles.tell(about, wrong);
  await troubles.everyTellingKept();
  return store.transaction((tx) => tx.troublesOldestFirst());
}

describe("a trouble that was told no more for the days of the policy", () => {
  it("is said again when it is told after that, as the store counts it as a new one", async () => {
    await tellAndReadKeptTroubles(QUOTA, ["Not signed in."]);
    clock.advance(DAYS_MS);
    const [kept] = await tellAndReadKeptTroubles(QUOTA, ["Not signed in."]);
    expect(said).toEqual(["Not signed in.", "Not signed in."]);
    expect(kept).toMatchObject({ firstTold: START_MS + DAYS_MS, lastTold: START_MS + DAYS_MS });
  });

  it("is still the same one, and said once, when it was told again before they passed", async () => {
    await tellAndReadKeptTroubles(QUOTA, ["Not signed in."]);
    clock.advance(DAYS_MS - 1);
    await tellAndReadKeptTroubles(QUOTA, ["Not signed in."]);
    clock.advance(DAYS_MS - 1);
    const [kept] = await tellAndReadKeptTroubles(QUOTA, ["Not signed in."]);
    expect(said).toEqual(["Not signed in."]);
    expect(kept).toMatchObject({ firstTold: START_MS, lastTold: START_MS + 2 * (DAYS_MS - 1) });
  });

  it("is over whatever else was told meanwhile, and ends nothing of what was", async () => {
    await tellAndReadKeptTroubles(QUOTA, ["Not signed in."]);
    clock.advance(DAYS_MS - 1);
    await tellAndReadKeptTroubles(WORK, ["The forge is away."]);
    clock.advance(1);
    await tellAndReadKeptTroubles(WORK, ["The forge is away."]);
    await tellAndReadKeptTroubles(QUOTA, ["Not signed in."]);
    expect(said).toEqual(["Not signed in.", "The forge is away.", "Not signed in."]);
  });
});

describe("the words of a trouble that a program wrote", () => {
  it.each([
    [
      "were cut in the middle of an emoji",
      `${"y".repeat(993)}\u{1f600}${"z".repeat(10)}`,
      `${"y".repeat(993)}\ufffd [cut]`,
    ],
    ["hold half an emoji, cut before they were told", "The forge said \ud83d", "The forge said \ufffd"],
    ["hold a character that ends a text", "no\0git\0", "no git"],
  ])(
    "are kept as they are said, and found again when told again, when they %s",
    async (_what, wrote, shown) => {
      await tellAndReadKeptTroubles(QUOTA, [wrote]);
      clock.advance(1);
      expect(await tellAndReadKeptTroubles(QUOTA, [wrote])).toEqual([
        { about: QUOTA, words: shown, firstTold: START_MS, lastTold: START_MS + 1 },
      ]);
      expect(said).toEqual([shown]);
    },
  );
});
