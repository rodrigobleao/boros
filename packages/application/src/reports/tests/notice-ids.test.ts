import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handleCommand } from "../../log/handle-command.ts";
import type { PendingEffect } from "../../ports.ts";
import { type ProjectConfig, ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, mortal } from "../../testing/deaths.ts";
import { FakeWorld, TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { FakeRecords } from "../../testing/records.ts";
import { fromOwner, historyOf, oneStep, plan, statusOf, stream, tell } from "../../testing/requests.ts";

const cancel = { type: "CancelStream", why: "Not now." } as const;
const resume = { type: "ResumeStream" } as const;

/** A stream of one step, worked until nothing is left: it reaches the trunk, and its end is told. */
async function work(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

/** The notices that wait to be told. */
async function waiting(app: TestApplication): Promise<PendingEffect[]> {
  const pending = await app.store.transaction((tx) => tx.pendingEffects());
  return pending.filter(({ effect }) => effect.kind === "Announce");
}

/** The ids that the end of the stream `stream-1` of a project was told under, in a boros of its own. */
async function toldIn(project: ProjectConfig): Promise<string[]> {
  const app = testApplication({ project });
  const meta = { ...fromOwner("plan-stream-1", project.id), organization: project.organization };
  const planned = { type: "PlanStream", intent: "Sell books", plan: oneStep } as const;
  await app.store.transaction((tx) => handleCommand(app, tx, meta, stream, planned));
  await runUntilIdle(app);
  return app.world.notices.map((notice) => notice.id);
}

/** What a boros of these tests is made of besides its store, its world and its ids. */
type Parts = { project?: ProjectConfig; records?: FakeRecords };

/** A project whose changes get a record at the forge before they enter the trunk. */
const recorded = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  pullRequests: { repository: "acme/shop" },
});

/** A forge that fails to open the first record it is asked for, and opens the others. */
function failingOnce(): FakeRecords {
  const records = new FakeRecords();
  let failed = false;
  records.onOpen = () => {
    if (failed) return;
    failed = true;
    throw new Error("The forge did not answer.");
  };
  return records;
}

/**
 * A stream worked into the trunk, whose store loses the commit that recorded the merge and asked
 * for the notice while the notice is told. That attempt dies right after it, as a process that is
 * killed, and another process works again over the same store and the same world.
 */
async function toldAfterALostCommit(parts: () => Parts) {
  // The notice is the last call to the outside world: the attempt dies right after it.
  const calls = await callsIn(testApplication(parts()), work);
  const store = new MemoryStore();
  const world = new FakeWorld();
  let lost = false;
  world.onNotice = () => {
    if (lost) return;
    lost = true;
    store.loseLastCommit();
  };
  const made = parts();
  const dying = mortal(testApplication({ ...made, store, world, ids: sequentialIds("first") }), {
    atCall: calls,
    moment: "after",
  });
  await Promise.race([work(dying.app), dying.died]);
  await dying.atRest();
  const survivor = testApplication({ ...made, store, world, ids: sequentialIds("second") });
  // What the store kept: the stream on its way into the trunk, and no notice to tell.
  expect(lost).toBe(true);
  expect((await statusOf(survivor, stream)).status).not.toBe("merged");
  const left = await store.transaction((tx) => tx.pendingEffects());
  expect(left.map(({ effect }) => effect.kind)).toEqual(["Integrate"]);

  await runUntilIdle(survivor);
  return { survivor, world };
}

describe("the id of a notice", () => {
  it("is the same when the store loses the commit of the merge while the notice is told: one notice", async () => {
    const { survivor, world } = await toldAfterALostCommit(() => ({}));

    const neverReadWithoutChecks = { kind: "asked", reading: 1 };
    expect(await statusOf(survivor, stream)).toEqual({
      status: "merged",
      commit: world.trunk,
      trunk: neverReadWithoutChecks,
    });
    const merged = (await historyOf(survivor, stream)).filter(({ body }) => body.type === "StreamMerged");
    expect(merged).toHaveLength(1);
    expect(world.notices).toHaveLength(2);
    expect(new Set(world.notices.map((notice) => notice.id)).size).toBe(1);
  });

  it("is the same when the way back into the trunk records one event more than the first way did", async () => {
    // The forge fails to open the record of the change the first time only: the way back notes where it is seen.
    const { survivor, world } = await toldAfterALostCommit(() => ({
      project: recorded,
      records: failingOnce(),
    }));

    const kinds = (await historyOf(survivor, stream)).map(({ body }) => body.type);
    expect(kinds.slice(-2)).toEqual(["ChangeRecorded", "StreamMerged"]);
    expect(kinds.filter((kind) => kind === "ChangeRecorded")).toHaveLength(1);
    expect(world.notices).toHaveLength(2);
    expect(new Set(world.notices.map((notice) => notice.id)).size).toBe(1);
  });

  // Each test below looks at the notice that waits before it is told: two notices under one id
  // would leave the second one waiting for ever, and the work would never be idle.
  it("is another for each end of a stream that is taken up again and ends again the same way", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await tell(app, stream, cancel);
    await runUntilIdle(app);
    const told = app.world.notices.map(({ id }) => id);
    expect(told).toHaveLength(1);
    await tell(app, stream, resume);
    await tell(app, stream, cancel);

    const next = (await waiting(app)).map(({ id }) => id);
    expect(next).toHaveLength(1);
    expect(next).not.toEqual(told);
    await runUntilIdle(app);
    expect(app.world.notices).toMatchObject([
      { ending: "parked", reason: "cancelled" },
      { ending: "parked", reason: "cancelled" },
    ]);
    expect(new Set(app.world.notices.map((notice) => notice.id)).size).toBe(2);
  });

  it("is the same for the next end of a stream whether or not its park named another stream before it", async () => {
    const idOfNextEnd = async (names: readonly string[]) => {
      const app = testApplication({});
      await plan(app, stream, oneStep);
      for (const name of names) {
        const cameAfter = StreamIdSchema.parse(name);
        const ended = { type: "AfterEnded", cameAfter, how: "parked" } as const;
        const meta = fromOwner(`ended-${name}`);
        await app.store.transaction((tx) => handleCommand(app, tx, meta, stream, ended));
      }
      expect(await waiting(app)).toHaveLength(1);
      await tell(app, stream, resume);
      await tell(app, stream, cancel);
      return (await waiting(app)).at(-1)?.id;
    };

    const id = await idOfNextEnd(["books"]);
    expect(id).toBeDefined();
    expect(await idOfNextEnd(["books", "maps"])).toBe(id);
  });

  it("is another for each stream", async () => {
    const app = testApplication({});
    for (const id of [StreamIdSchema.parse("books"), StreamIdSchema.parse("maps")]) {
      await plan(app, id, oneStep);
      await tell(app, id, cancel);
    }

    expect(new Set((await waiting(app)).map(({ id }) => id)).size).toBe(2);
    await runUntilIdle(app);
    expect(new Set(app.world.notices.map((notice) => notice.id)).size).toBe(2);
  });

  it("is another for a stream of the same name in another project, or in another organization", async () => {
    const library = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "library" });
    const rival = ProjectConfigSchema.parse({ ...TEST_PROJECT, organization: "rival" });
    const told = [...(await toldIn(TEST_PROJECT)), ...(await toldIn(library)), ...(await toldIn(rival))];

    expect(told).toHaveLength(3);
    expect(new Set(told).size).toBe(3);
  });
});
