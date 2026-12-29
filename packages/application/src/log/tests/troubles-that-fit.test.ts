import { MS_PER_DAY } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handClock } from "../../testing/clocks.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { keepOpenTroubles } from "../keep-open-troubles.ts";
import { listTroublesToShow } from "../open-troubles.ts";
import {
  type SubjectOfTrouble,
  subjectOfMomentaryTroubles,
  subjectThatEnded,
  subjectThatMayWorkAgain,
} from "../troubles.ts";

const MOST_KEPT = 50;
const START_MS = 1_000;
const EXPIRED = "The secret has expired.";
const ASKED = subjectThatMayWorkAgain("what is asked of the project shop");
const ISSUES = subjectThatMayWorkAgain("the issues of the project shop");
const API = subjectOfMomentaryTroubles("the API");
const REMOTE = subjectOfMomentaryTroubles("the remote of the project shop");
const NOTICE = subjectThatEnded("the effect of the notice");

const numbersUpTo = (count: number) => Array.from({ length: count }, (_, index) => index + 1);
const wordsOf = (number: number) => `The part ${number} went wrong.`;

async function startKeeping() {
  const store = new MemoryStore();
  const clock = handClock(START_MS);
  const troubles = new RecordedTroubles();
  let writes = 0;
  const transaction: typeof store.transaction = (work) => {
    writes += 1;
    return store.transaction(work);
  };
  const countingStore = { transaction, close: () => store.close() };
  await keepOpenTroubles({ clock, troubles, store: countingStore }, () => {});
  const tellLater = (subject: SubjectOfTrouble, ...wrong: string[]) => {
    clock.advance(1);
    troubles.tell(subject, wrong);
  };
  const letEveryWriteEnd = async () => {
    for (let turn = 0; turn <= 2 * MOST_KEPT; turn += 1) await store.transaction(() => {});
  };
  const shown = async () => {
    await letEveryWriteEnd();
    return (await listTroublesToShow({ store, clock })).map(({ words }) => words);
  };
  const countWrites = async () => {
    await letEveryWriteEnd();
    return writes;
  };
  return { store, clock, troubles, tellLater, shown, countWrites };
}

describe("the troubles that are kept when more are open than fit", () => {
  it("keeps the newest when each is of another thing", async () => {
    const { tellLater, shown } = await startKeeping();
    const numbers = numbersUpTo(MOST_KEPT);
    for (const number of numbers) tellLater(subjectThatEnded(`the effect ${number}`), wordsOf(number));
    expect(await shown()).toEqual(numbers.map(wordsOf));

    tellLater(subjectThatEnded("the effect of after"), "The last one.");
    expect(await shown()).toEqual([...numbers.slice(1).map(wordsOf), "The last one."]);
  });

  it("keeps the newest of a thing that goes wrong in more ways than fit, in one telling or in many", async () => {
    const { tellLater, shown } = await startKeeping();
    const words = numbersUpTo(MOST_KEPT + 1).map(wordsOf);
    for (const each of words) tellLater(API, each);
    expect(await shown()).toEqual(words.slice(1));

    tellLater(API);
    tellLater(ISSUES, ...words);
    expect(await shown()).toEqual(words.slice(1));
  });

  it.each([
    ["a secret that expired, beside requests that fail", ASKED, API],
    ["a secret that expired, beside issues that cannot be read", ASKED, ISSUES],
    ["a notice that was given up, beside requests that fail", NOTICE, API],
    ["a remote that was moved back, beside requests that fail", REMOTE, API],
  ])("never lets one thing push out the only trouble of another: %s", async (_what, alone, crowd) => {
    const { tellLater, shown } = await startKeeping();
    tellLater(alone, EXPIRED);
    const words = numbersUpTo(MOST_KEPT).map(wordsOf);
    if (crowd.kind === "momentary") for (const each of words) tellLater(crowd, each);
    else tellLater(crowd, ...words);
    expect(await shown()).toEqual([EXPIRED, ...words.slice(1)]);
  });

  it("keeps one that lasts before any that is shown for a day, however many things ended since", async () => {
    const { clock, tellLater, shown } = await startKeeping();
    tellLater(ASKED, EXPIRED);
    const numbers = numbersUpTo(MOST_KEPT);
    for (const number of numbers) tellLater(subjectThatEnded(`the effect ${number}`), wordsOf(number));
    expect(await shown()).toEqual([EXPIRED, ...numbers.slice(1).map(wordsOf)]);

    clock.advance(MS_PER_DAY);
    tellLater(ASKED, EXPIRED);
    expect(await shown()).toEqual([EXPIRED]);
  });
});

describe("a trouble that found no room", () => {
  it("comes back once there is room, with the instant it was first told at, though nobody told it anew", async () => {
    const { store, tellLater, shown } = await startKeeping();
    tellLater(ASKED, EXPIRED);
    const numbers = numbersUpTo(MOST_KEPT);
    const partOf = (number: number) => subjectThatMayWorkAgain(`the part ${number}`);
    for (const number of numbers) tellLater(partOf(number), wordsOf(number));
    expect(await shown()).toEqual(numbers.map(wordsOf));

    tellLater(partOf(7));
    const left = numbers.filter((number) => number !== 7).map(wordsOf);
    expect(await shown()).toEqual([EXPIRED, ...left]);
    const [oldest] = await store.transaction((tx) => tx.openTroubles());
    expect(oldest).toEqual({ ...ASKED, words: EXPIRED, since: START_MS + 1 });
  });

  it("costs no write at each pass, also when all were first told at one instant", async () => {
    const { troubles, shown, countWrites } = await startKeeping();
    const parts = numbersUpTo(MOST_KEPT + 2).map((number) => subjectThatMayWorkAgain(`the part ${number}`));
    const makePass = () => {
      for (const part of parts) troubles.tell(part, [`It is about ${part.about}.`]);
    };
    makePass();
    const [writes, before] = [await countWrites(), await shown()];
    expect(before).toHaveLength(MOST_KEPT);
    for (let pass = 0; pass < 3; pass += 1) makePass();
    expect(await countWrites()).toBe(writes);
    expect(await shown()).toEqual(before);
  });

  it("drops for good a momentary trouble that finds no room", async () => {
    const { tellLater, shown } = await startKeeping();
    const parts = numbersUpTo(MOST_KEPT).map((number) => subjectThatMayWorkAgain(`the part ${number}`));
    for (const part of parts) tellLater(part, `It is about ${part.about}.`);
    tellLater(API, "There are no ids left.");
    for (const part of parts) tellLater(part);
    expect(await shown()).toEqual([]);
  });
});
