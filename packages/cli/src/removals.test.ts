import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ProjectConfigSchema,
  REMOVING_AT_ONCE_STREAMS,
  removeEnded,
  runUntilIdle,
  type WorkStore,
} from "@boros/application";
import {
  directoryOf,
  type FakeEnding,
  handClock,
  MemoryStore,
  oneStep,
  plan,
  RecordedTroubles,
  TEST_POLICY,
  TEST_PROJECT,
  testApplication,
  until,
} from "@boros/application/testing";
import { CommandGates } from "@boros/gates-command";
import { nodeJob } from "@boros/jobs";
import { EffectIdSchema, MS_PER_DAY, type StreamId, StreamIdSchema } from "@boros/kernel";
import { ProcessRuntime } from "@boros/runtime-process";
import { afterEach, describe, expect, it } from "vitest";
import { leftoversOf } from "./leftovers.ts";
import { REMOVING_EVERY_MS, Removals } from "./removals.ts";
import { serve } from "./serve.ts";

const BLOG = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });
const DAYS_MS = TEST_POLICY.evidence.removeAfterDays * MS_PER_DAY;
const RUN = EffectIdSchema.parse("run-1");
const ROUND = EffectIdSchema.parse("round-1");
const SHOP = "what the streams of the project shop left";
const OF_THE_BLOG = "what the streams of the project blog left";

/** More streams in the trunk than one idle moment removes the leftovers of, in the order they were made. */
const merged = Array.from({ length: REMOVING_AT_ONCE_STREAMS + 2 }, (_, index) =>
  StreamIdSchema.parse(`merged-${index + 1}`),
);
const going = StreamIdSchema.parse("going");

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** Writes what a job that ended leaves in its folder, with what a sandbox leaves in its temporary one. */
function endedJob(dir: string): void {
  mkdirSync(join(dir, "tmp"), { recursive: true });
  writeFileSync(join(dir, "output.log"), "what it printed\n");
  writeFileSync(join(dir, "tmp", "scratch"), "left by a killed command");
}

/**
 * An application that works on the shop and on the blog, over a data folder of its own in which the
 * runs and the gates are laid out as the cli wires them. The streams of the shop entered the trunk,
 * one after the other, exactly the days of the policy ago, and one is under way still. Each left a
 * run and a round of gates in the data folder. Without `underWay`, the folders of the stream that would
 * be under way are there, and no stream of the log owns them.
 */
async function staged(store: WorkStore = new MemoryStore(), underWay = true) {
  const dataDir = mkdtempSync(join(tmpdir(), "boros-removals-"));
  folders.push(dataDir);
  const clock = handClock();
  const troubles = new RecordedTroubles();
  const shop = testApplication({ clock, troubles, store });
  shop.world.onRun = (request) =>
    request.run.stream === going ? new Promise<FakeEnding>(() => {}) : { kind: "succeeded", summary: "done" };
  for (const stream of merged) await plan(shop, stream, oneStep);
  await runUntilIdle(shop);
  if (underWay) {
    await plan(shop, going, oneStep);
    void runUntilIdle(shop);
    await until(() => shop.world.requests.some((request) => request.run.stream === going));
  }
  const runtime = new ProcessRuntime(join(dataDir, "runs"), (dir) => nodeJob("unused.ts", [dir]));
  const gates = new CommandGates(join(dataDir, "evidence"));
  const runOf = (stream: StreamId) => runtime.folderOf({ stream, id: RUN });
  const roundOf = (stream: StreamId) => gates.folderOf({ stream, id: ROUND });
  for (const stream of [...merged, going]) {
    endedJob(runOf(stream));
    endedJob(join(roundOf(stream), "1-lint"));
  }
  const app = {
    ...shop,
    projects: directoryOf(TEST_PROJECT, BLOG),
    leftovers: leftoversOf(dataDir, runtime, gates),
  };
  clock.advance(DAYS_MS);
  /** The streams whose run and round of gates are still in the data folder, each a whole or not at all. */
  const holding = () =>
    [...merged, going].filter((stream) => {
      const [run, round] = [existsSync(runOf(stream)), existsSync(roundOf(stream))];
      expect(round).toBe(run);
      return run;
    });
  return { app, clock, troubles, dataDir, holding };
}

describe("the passes over what the streams that ended left", () => {
  it("are a day apart", () => {
    expect(REMOVING_EVERY_MS).toBe(86_400_000);
  });

  it("remove the folders of a stream that ended only after the days of the policy, a batch at each idle moment, and never those of one under way", async () => {
    const { app, clock, troubles, holding } = await staged();
    const removals = new Removals(app);
    const first = clock.now();

    // The first pass comes at once, and finds nothing due yet in either project.
    expect(await removals.whenIdle()).toBe(first);
    expect(await removals.whenIdle()).toBe(first + MS_PER_DAY);
    expect(holding()).toEqual([...merged, going]);
    clock.advance(1);
    expect(await removals.whenIdle()).toBe(first + MS_PER_DAY);
    expect(holding()).toEqual([...merged, going]);

    // The next pass comes a day after the last one began, and goes on while some are left.
    clock.advance(MS_PER_DAY - 1);
    const second = clock.now();
    expect(await removals.whenIdle()).toBe(second);
    expect(holding()).toEqual([...merged.slice(REMOVING_AT_ONCE_STREAMS), going]);
    clock.advance(1);
    expect(await removals.whenIdle()).toBe(second + 1);
    expect(holding()).toEqual([going]);
    expect(await removals.whenIdle()).toBe(second + MS_PER_DAY);
    expect(holding()).toEqual([going]);
    expect(troubles.told.filter(({ wrong }) => wrong.length > 0)).toEqual([]);
    expect(troubles.told.map(({ about }) => about)).toEqual([SHOP, OF_THE_BLOG, SHOP, SHOP, OF_THE_BLOG]);

    expect(await app.leftovers.statusOf(StreamIdSchema.parse("merged-1"))).toEqual({
      status: "removed",
      afterDays: 30,
    });
    expect(await app.leftovers.statusOf(going)).toEqual({ status: "kept" });
    clock.advance(400 * MS_PER_DAY);
    await removals.whenIdle();
    expect(holding()).toEqual([going]);
  });

  it("tell what kept the folders of a stream as a trouble of its project, for the whole pass, and try each stream once in it", async () => {
    const { app, clock, troubles, dataDir, holding } = await staged();
    // Where the record of a removal goes, a file stands: no removal can be recorded.
    writeFileSync(join(dataDir, "removed"), "");
    const removals = new Removals(app);
    clock.advance(1);
    const start = clock.now();

    expect(await removals.whenIdle()).toBe(start);
    expect(await removals.whenIdle()).toBe(start);
    expect(await removals.whenIdle()).toBe(start + MS_PER_DAY);
    expect(holding()).toEqual([...merged, going]);
    const [batch, rest, blog] = troubles.told;
    expect(batch?.about).toBe(SHOP);
    expect(batch?.wrong).toHaveLength(REMOVING_AT_ONCE_STREAMS);
    expect(batch?.wrong[0]).toMatch(/^In the project shop: What the stream merged-1 left was not removed\. /);
    expect(rest?.about).toBe(SHOP);
    expect(rest?.wrong).toHaveLength(merged.length);
    expect(rest?.wrong.slice(0, REMOVING_AT_ONCE_STREAMS)).toEqual(batch?.wrong);
    expect(blog).toEqual({ about: OF_THE_BLOG, wrong: [] });
  });

  it("finish a removal that a boros which died cut short, and keep the days of its record", async () => {
    const { app, clock, dataDir, holding } = await staged();
    const [first, second] = merged;
    // What a boros that died right after it wrote the records leaves: every folder of the first in
    // its place, and the runs of the second moved aside.
    mkdirSync(join(dataDir, "removed"), { recursive: true });
    for (const stream of [first, second]) {
      const removal = { afterDays: 45, runs: [RUN], rounds: [ROUND] };
      writeFileSync(join(dataDir, "removed", `${stream}.json`), JSON.stringify({ removals: [removal] }));
    }
    mkdirSync(join(dataDir, "removing"), { recursive: true });
    renameSync(join(dataDir, "runs", `${second}`), join(dataDir, "removing", `${second}`));
    for (const stream of [first, second]) {
      expect(await app.leftovers.statusOf(StreamIdSchema.parse(stream))).toEqual({
        status: "removing",
        afterDays: 45,
      });
    }
    clock.advance(1);

    expect((await removeEnded(app, TEST_PROJECT)).removed).toEqual(merged.slice(0, REMOVING_AT_ONCE_STREAMS));
    expect(holding()).toEqual([...merged.slice(REMOVING_AT_ONCE_STREAMS), going]);
    expect(existsSync(join(dataDir, "removing", `${second}`))).toBe(false);
    for (const stream of [first, second]) {
      expect(await app.leftovers.statusOf(StreamIdSchema.parse(stream))).toEqual({
        status: "removed",
        afterDays: 45,
      });
    }
  });

  it.each([
    ["an error", new Error("The store is gone."), "The store is gone."],
    ["something that is no error", "gone", "gone"],
  ])(
    "tell a log that could not be read, with %s, as what went wrong for each project",
    async (_what, thrown, heard) => {
      const store = new MemoryStore();
      const state = { broken: false };
      const breaking: WorkStore = {
        close: () => {},
        transaction: (work) => (state.broken ? Promise.reject(thrown) : store.transaction(work)),
      };
      const { app, clock, troubles, holding } = await staged(breaking);
      clock.advance(1);
      state.broken = true;
      const removals = new Removals(app);

      expect(await removals.whenIdle()).toBe(clock.now());
      expect(await removals.whenIdle()).toBe(clock.now() + MS_PER_DAY);
      expect(holding()).toEqual([...merged, going]);
      expect(troubles.told).toEqual([
        { about: SHOP, wrong: [`In the project shop: Nothing that the streams left was removed. ${heard}`] },
        {
          about: OF_THE_BLOG,
          wrong: [`In the project blog: Nothing that the streams left was removed. ${heard}`],
        },
      ]);
    },
  );
});

describe("a boros that serves", () => {
  it("removes, once its work is done, the folders of the streams that ended long ago, batch after batch, and keeps those that no stream owns", async () => {
    // A run that never ends would keep the work from its idle moment.
    const { app, clock, dataDir, holding } = await staged(new MemoryStore(), false);
    clock.advance(1);
    const told = Promise.withResolvers<void>();
    const troubles = app.troubles;
    const watched = {
      ...app,
      // The pass is over once the blog, which comes last, is told of.
      troubles: {
        tell: (about: string, wrong: readonly string[]) => {
          troubles.tell(about, wrong);
          if (about === OF_THE_BLOG) told.resolve();
        },
      },
    };
    const serving = await serve(watched, dataDir, { tokens: [] }, "127.0.0.1:0");
    try {
      await told.promise;
      expect(holding()).toEqual([going]);
    } finally {
      await serving.close();
    }
  });
});
