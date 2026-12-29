import { type ProjectConfig, ProjectConfigSchema, runUntilIdle } from "@boros/application";
import {
  directoryOf,
  endStopOfQueue,
  handClock,
  MemoryStore,
  oneStep,
  plan,
  stopQueue,
  TEST_PROJECT,
  testApplication,
} from "@boros/application/testing";
import { InstantSchema, MS_PER_MINUTE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { MAX_STATUS_DETAIL_CHARS } from "../../constants.ts";
import { overview } from "../commands.ts";
import { listLinesOfProjectStatus } from "../status.ts";

const BLOG = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });
const SINCE = InstantSchema.parse(1_700_000_000_000);
const NOTHING_DONE = "0 under way, 0 merged in the last 24 hours";
const STOPPED_SHOP = "The queue of the project shop has been stopped since 2023-11-14T22:13:20.000Z.";
const REHEARSAL_PACE_MS = 10 * MS_PER_MINUTE;

const id = (name: string) => StreamIdSchema.parse(name);

function applicationOf(...projects: ProjectConfig[]) {
  return { ...testApplication({ clock: handClock() }), projects: directoryOf(...projects) };
}

async function statusOfShopStoppedBy(firstLines: string, gate = "rules"): Promise<string[]> {
  const app = applicationOf(TEST_PROJECT);
  await stopQueue(app, TEST_PROJECT, { gate, firstLines, since: SINCE });
  return listLinesOfProjectStatus(app, TEST_PROJECT);
}

describe("boros status, of a queue that one cause stopped", () => {
  it("says right after the counts and before the streams which queue is stopped, since when, by which command and what it left", async () => {
    const app = applicationOf(TEST_PROJECT);
    await plan(app, id("books"), oneStep);
    await plan(app, id("maps"), oneStep);
    const firstLines = "ended by a signal, with exit code 134\nAborted\n  at listen";
    await stopQueue(app, TEST_PROJECT, { gate: "rules", firstLines, since: SINCE });
    const streams = await overview(app);
    expect(streams).toHaveLength(2);
    expect(await listLinesOfProjectStatus(app, TEST_PROJECT)).toEqual([
      "2 under way, 0 merged in the last 24 hours",
      `${STOPPED_SHOP} The command rules could not run. It reported: ended by a signal, with exit code 134 Aborted at listen`,
      ...streams,
    ]);
  });

  it("names the one of two projects that is stopped, whichever of them is asked about, and both when both are", async () => {
    const app = applicationOf(TEST_PROJECT, BLOG);
    await stopQueue(app, BLOG, { gate: "install", firstLines: "Aborted", since: SINCE });
    const ofBlog =
      "The queue of the project blog has been stopped since 2023-11-14T22:13:20.000Z. The command install could not run. It reported: Aborted";
    expect(await listLinesOfProjectStatus(app, TEST_PROJECT)).toEqual([NOTHING_DONE, ofBlog]);
    expect(await listLinesOfProjectStatus(app, BLOG)).toEqual([NOTHING_DONE, ofBlog]);

    await stopQueue(app, TEST_PROJECT, { gate: "rules", firstLines: "Killed", since: SINCE });
    expect(await listLinesOfProjectStatus(app, BLOG)).toEqual([
      NOTHING_DONE,
      `${STOPPED_SHOP} The command rules could not run. It reported: Killed`,
      ofBlog,
    ]);
  });

  it("takes out of the command and of what it printed all that commands a terminal, and stays on one line", async () => {
    const printed =
      "\u001b[31mended by a signal\u001b[0m\r\n\r\n\tAbor\u202eted\u0007\n\u001b]0;owned\u0007at\tlisten\u001b[2J";
    expect(await statusOfShopStoppedBy(printed, "\u001b[1mrules\u001b[0m\nof boros")).toEqual([
      NOTHING_DONE,
      `${STOPPED_SHOP} The command rules of boros could not run. It reported: ended by a signal Aborted at listen`,
    ]);
  });

  it("cuts why it is stopped to the length of a detail, and leaves alone what just fits", async () => {
    const told = "The command rules could not run. It reported: ";
    const room = MAX_STATUS_DETAIL_CHARS - told.length;
    expect(await statusOfShopStoppedBy("w".repeat(room))).toEqual([
      NOTHING_DONE,
      `${STOPPED_SHOP} ${told}${"w".repeat(room)}`,
    ]);
    expect(await statusOfShopStoppedBy("w".repeat(room + 1))).toEqual([
      NOTHING_DONE,
      `${STOPPED_SHOP} ${told}${"w".repeat(room - " [cut]".length)} [cut]`,
    ]);
  });

  it("says that the command reported nothing when no line of it can be seen", async () => {
    expect(await statusOfShopStoppedBy("\u001b[31m\n \n")).toEqual([
      NOTHING_DONE,
      `${STOPPED_SHOP} The command rules could not run. It reported nothing.`,
    ]);
  });

  it("reads the store at each call, and prints what it did before the stop once that ended", async () => {
    const app = applicationOf(TEST_PROJECT);
    await plan(app, id("books"), oneStep);
    const before = await listLinesOfProjectStatus(app, TEST_PROJECT);
    expect(before).toEqual(["1 under way, 0 merged in the last 24 hours", ...(await overview(app))]);
    await stopQueue(app);
    expect(await listLinesOfProjectStatus(app, TEST_PROJECT)).toHaveLength(before.length + 1);
    await endStopOfQueue(app);
    expect(await listLinesOfProjectStatus(app, TEST_PROJECT)).toEqual(before);
  });

  it("says to a process that does none of the work what stopped it, until a rehearsal passes", async () => {
    const store = new MemoryStore();
    const clock = handClock(SINCE);
    const working = testApplication({ store, clock });
    const asking = testApplication({ store, clock });
    working.world.onGates = () => ({ kind: "could_not_run", gate: "tests", detail: "Aborted" });
    await plan(working, id("books"), oneStep);
    await plan(working, id("maps"), oneStep);
    await runUntilIdle(working);
    expect(await listLinesOfProjectStatus(asking, TEST_PROJECT)).toEqual([
      NOTHING_DONE,
      `${STOPPED_SHOP} The command tests could not run. It reported: Aborted`,
      expect.stringMatching(/^books {2}parked: could_not_run\. /),
      expect.stringMatching(/^maps {2}parked: could_not_run\. /),
    ]);

    working.world.onGates = () => ({ kind: "passed" });
    clock.advance(REHEARSAL_PACE_MS);
    await runUntilIdle(working);
    expect(await listLinesOfProjectStatus(asking, TEST_PROJECT)).toEqual([
      "0 under way, 2 merged in the last 24 hours",
      expect.stringMatching(/^books {2}merged at /),
      expect.stringMatching(/^maps {2}merged at /),
    ]);
  });
});
