import {
  keepOpenTroubles,
  runUntilIdle,
  subjectOfMomentaryTroubles,
  subjectThatEnded,
  subjectThatMayWorkAgain,
} from "@boros/application";
import {
  handClock,
  oneStep,
  plan,
  stopQueue,
  TEST_PROJECT,
  testApplication,
} from "@boros/application/testing";
import { InstantSchema, MS_PER_DAY, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { MAX_STATUS_DETAIL_CHARS } from "../../constants.ts";
import { TroublesSaidOnce } from "../../shared/troubles.ts";
import { overview } from "../commands.ts";
import { listLinesOfProjectStatus } from "../status.ts";

const START_MS = 1_700_000_000_000;
const SINCE_START = "  since 2023-11-14T22:13:20.000Z: ";
const TITLE = "open troubles, the oldest first:";
const COUNTS = "0 under way, 0 merged in the last 24 hours";
const DISK = subjectThatMayWorkAgain("the disk");
const ISSUES = subjectThatMayWorkAgain("what is asked of the project shop");
const NOTICE = subjectThatEnded("the effect effect-1");
const API = subjectOfMomentaryTroubles("the API");

async function borosThatKeepsTroubles() {
  const clock = handClock(START_MS);
  const app = testApplication({ clock, troubles: new TroublesSaidOnce(() => {}) });
  const keeping = await keepOpenTroubles(app, () => {});
  const statusOfShop = async () => {
    await keeping.endAfterLastWrite();
    return listLinesOfProjectStatus(app, TEST_PROJECT);
  };
  return { app, clock, statusOfShop };
}

async function statusWithTrouble(words: string): Promise<string[]> {
  const { app, statusOfShop } = await borosThatKeepsTroubles();
  app.troubles.tell(ISSUES, [words]);
  return statusOfShop();
}

describe("boros status, of what goes wrong and stops no work", () => {
  it("says nothing of it when no trouble is open, or when each is over", async () => {
    const { app, statusOfShop } = await borosThatKeepsTroubles();
    app.troubles.tell(DISK, ["The disk is short."]);
    app.troubles.tell(DISK, []);
    expect(await statusOfShop()).toEqual([COUNTS]);
  });

  it("counts one in its first line, and says after the streams since when and in which words", async () => {
    const { app, statusOfShop } = await borosThatKeepsTroubles();
    await plan(app, StreamIdSchema.parse("books"), oneStep);
    app.troubles.tell(ISSUES, ["The secret has expired."]);
    const streams = await overview(app);
    expect(streams).toHaveLength(1);
    expect(await statusOfShop()).toEqual([
      "1 under way, 0 merged in the last 24 hours, 1 open trouble",
      ...streams,
      TITLE,
      `${SINCE_START}The secret has expired.`,
    ]);
  });

  it("lists many the oldest first, and one of a thing that ended for a day at the most", async () => {
    const { app, clock, statusOfShop } = await borosThatKeepsTroubles();
    app.troubles.tell(NOTICE, ["The notice was lost."]);
    clock.advance(60_000);
    app.troubles.tell(ISSUES, ["The secret has expired."]);
    clock.advance(60_000);
    app.troubles.tell(DISK, ["The disk is short."]);
    const lasting = [
      "  since 2023-11-14T22:14:20.000Z: The secret has expired.",
      "  since 2023-11-14T22:15:20.000Z: The disk is short.",
    ];
    expect(await statusOfShop()).toEqual([
      `${COUNTS}, 3 open troubles`,
      TITLE,
      `${SINCE_START}The notice was lost.`,
      ...lasting,
    ]);
    clock.advance(MS_PER_DAY);
    expect(await statusOfShop()).toEqual([`${COUNTS}, 2 open troubles`, TITLE, ...lasting]);
  });

  it("lists each request that the API failed to serve, for a day from the last time it failed so", async () => {
    const { app, clock, statusOfShop } = await borosThatKeepsTroubles();
    app.troubles.tell(API, ["The database is locked."]);
    app.troubles.tell(API, ["There are no ids left."]);
    clock.advance(60_000);
    app.troubles.tell(API, ["The database is locked."]);
    const failedAgain = "  since 2023-11-14T22:14:20.000Z: The database is locked.";
    expect(await statusOfShop()).toEqual([
      `${COUNTS}, 2 open troubles`,
      TITLE,
      `${SINCE_START}There are no ids left.`,
      failedAgain,
    ]);
    clock.advance(MS_PER_DAY - 60_000);
    expect(await statusOfShop()).toEqual([`${COUNTS}, 1 open trouble`, TITLE, failedAgain]);
    clock.advance(60_000);
    expect(await statusOfShop()).toEqual([COUNTS]);
  });

  it("takes out of the words all that commands a terminal", async () => {
    const told = "\u001b[31mThe forge\u001b[0m\tsaid\r\n\u001b]0;owned\u0007no\u202e.\u001b[2J";
    expect(await statusWithTrouble(told)).toEqual([
      `${COUNTS}, 1 open trouble`,
      TITLE,
      `${SINCE_START}The forge said no.`,
    ]);
  });

  it("cuts the words to the length of a detail, and leaves alone what just fits", async () => {
    const fits = "w".repeat(MAX_STATUS_DETAIL_CHARS);
    expect((await statusWithTrouble(fits)).at(-1)).toBe(`${SINCE_START}${fits}`);
    const cut = `${"w".repeat(MAX_STATUS_DETAIL_CHARS - " [cut]".length)} [cut]`;
    expect((await statusWithTrouble(`${fits}w`)).at(-1)).toBe(`${SINCE_START}${cut}`);
  });

  it("shows a stopped queue once, on its own line, and counts it with the other troubles", async () => {
    const { app, statusOfShop } = await borosThatKeepsTroubles();
    const since = InstantSchema.parse(START_MS);
    await stopQueue(app, TEST_PROJECT, { gate: "rules", firstLines: "Aborted", since });
    await runUntilIdle(app);
    const stopped =
      "The queue of the project shop has been stopped since 2023-11-14T22:13:20.000Z. The command rules could not run. It reported: Aborted";
    app.troubles.tell(DISK, []);
    expect(await statusOfShop()).toEqual([`${COUNTS}, 1 open trouble`, stopped]);
  });

  it("shows a stopped queue once beside another trouble, which is alone in the section", async () => {
    const { app, statusOfShop } = await borosThatKeepsTroubles();
    const since = InstantSchema.parse(START_MS);
    await stopQueue(app, TEST_PROJECT, { gate: "rules", firstLines: "Aborted", since });
    await runUntilIdle(app);
    app.troubles.tell(DISK, ["The disk is short."]);
    const lines = await statusOfShop();
    expect(lines[0]).toBe(`${COUNTS}, 2 open troubles`);
    expect(lines.filter((line) => line.includes("has been stopped since"))).toHaveLength(1);
    expect(lines.slice(2)).toEqual([TITLE, `${SINCE_START}The disk is short.`]);
  });
});
