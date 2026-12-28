import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectConfigSchema, runUntilIdle, type WorkStore } from "@boros/application";
import {
  directoryOf,
  type FakeEnding,
  handClock,
  MemoryStore,
  oneStep,
  plan,
  RecordedTroubles,
  statusOf,
  stream,
  TEST_PROJECT,
  tell,
  testApplication,
  until,
} from "@boros/application/testing";
import { MS_PER_DAY } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { serve } from "../serve.ts";
import { SHELVING_EVERY_MS, Shelvings } from "../shelvings.ts";

const BLOG = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });
const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
const LONG_MS = 3 * MS_PER_DAY + 1;

/**
 * An application that works on the shop and on the blog. A stream of the shop was cancelled while
 * its run worked, longer ago than a parked stream keeps its folder. Every order to shelve is written down.
 */
async function staged(store: WorkStore = new MemoryStore()) {
  const clock = handClock();
  const troubles = new RecordedTroubles();
  const shop = testApplication({ clock, troubles, store });
  const app = { ...shop, projects: directoryOf(TEST_PROJECT, BLOG) };
  app.world.onRun = () => new Promise<FakeEnding>(() => {});
  await plan(app, stream, oneStep);
  const working = runUntilIdle(app);
  await until(() => app.world.requests.length === 1);
  await tell(app, stream, cancel);
  await working;
  expect((await statusOf(app, stream)).status).toBe("parked");
  clock.advance(LONG_MS);
  const asked: string[] = [];
  app.world.onShelve = (which) => {
    asked.push(which);
  };
  return { app, clock, troubles, asked };
}

describe("a pass over the workspaces of the projects", () => {
  it("shelves what is due in every project, and tells of each project that nothing went wrong", async () => {
    const { app, troubles, asked } = await staged();
    await new Shelvings(app).shelve();

    expect(asked).toEqual([stream]);
    expect(app.world.memory.isShelved(stream)).toBe(true);
    expect(troubles.told).toEqual([
      { about: "the workspaces of the project shop", wrong: [] },
      { about: "the workspaces of the project blog", wrong: [] },
    ]);
  });

  it("tells what kept a workspace in its folder as a trouble of its project, and goes on", async () => {
    const { app, troubles } = await staged();
    app.world.onShelve = () => {
      throw new Error("A git is at work in it.");
    };
    await new Shelvings(app).shelve();

    expect(app.world.memory.isShelved(stream)).toBe(false);
    expect(troubles.told).toEqual([
      {
        about: "the workspaces of the project shop",
        wrong: [
          "In the project shop: The workspace of the stream stream-1 was not shelved. A git is at work in it.",
        ],
      },
      { about: "the workspaces of the project blog", wrong: [] },
    ]);
  });

  it.each([
    ["an error", new Error("The store is gone."), "The store is gone."],
    ["something that is no error", "gone", "gone"],
  ])(
    "tells a log that could not be read, with %s, as what went wrong for each project",
    async (_what, thrown, heard) => {
      const store = new MemoryStore();
      const state = { broken: false };
      const breaking: WorkStore = {
        close: () => {},
        transaction: (work) => (state.broken ? Promise.reject(thrown) : store.transaction(work)),
      };
      const { app, troubles, asked } = await staged(breaking);
      state.broken = true;
      await new Shelvings(app).shelve();

      expect(asked).toEqual([]);
      expect(troubles.told).toEqual([
        {
          about: "the workspaces of the project shop",
          wrong: [`In the project shop: No workspace was shelved. ${heard}`],
        },
        {
          about: "the workspaces of the project blog",
          wrong: [`In the project blog: No workspace was shelved. ${heard}`],
        },
      ]);
    },
  );
});

describe("the passes of a boros that serves", () => {
  it("are an hour apart", () => {
    expect(SHELVING_EVERY_MS).toBe(3_600_000);
  });

  it("come in its idle moments: at once the first time, and then not before the pace has passed", async () => {
    const { app, clock, asked } = await staged();
    const shelvings = new Shelvings(app, 1_000);
    const first = clock.now();

    expect(await shelvings.whenIdle()).toBe(first + 1_000);
    expect(asked).toHaveLength(1);
    clock.advance(999);
    expect(await shelvings.whenIdle()).toBe(first + 1_000);
    expect(asked).toHaveLength(1);

    clock.advance(1);
    expect(await shelvings.whenIdle()).toBe(first + 2_000);
    expect(asked).toHaveLength(2);
  });

  it("are made by the boros that serves, once its work is done, with the pace of an hour", async () => {
    const { app, asked } = await staged();
    const dataDir = mkdtempSync(join(tmpdir(), "boros-shelvings-"));
    const serving = await serve(app, dataDir, { tokens: [] }, "127.0.0.1:0");
    try {
      await until(() => app.world.memory.isShelved(stream));
      expect(asked).toEqual([stream]);
    } finally {
      await serving.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
