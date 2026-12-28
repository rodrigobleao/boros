import { EffectIdSchema, MS_PER_DAY, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { answerPlanning, ask, carryingAtMost, shop } from "../../testing/divided.ts";
import { type FakeEnding, TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { oneStep, plan, statusOf, tell, until } from "../../testing/requests.ts";
import { shelveParked } from "../shelve.ts";

const cut = StreamIdSchema.parse("cut-short");
const held = StreamIdSchema.parse("held");
const late = StreamIdSchema.parse("late");
const done = StreamIdSchema.parse("done");

const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
const succeeded: FakeEnding = { kind: "succeeded", summary: "done" };
const never = TEST_POLICY.workspaces.shelveAfterDays * MS_PER_DAY;

/** Where the world in memory keeps the folder of a stream, and the file that a run of the stream writes there. */
const folderOf = (stream: string) => `memory://${stream}`;
const workOf = (stream: string) => `src/${stream}.ts`;

/**
 * An application whose project has four streams. One was cancelled while its run worked, and its
 * folder holds what the run left. One waits for someone to let its change into the trunk. Both
 * have been parked for exactly the days of the policy. One was cancelled two days after them, and
 * one is in the trunk.
 */
async function staged(policy = TEST_POLICY) {
  const clock = handClock();
  const app = testApplication({ clock, policy });
  const { world } = app;
  world.onRun = (request) => (request.run.stream === done ? succeeded : new Promise<FakeEnding>(() => {}));
  world.onChange = (stream) => ({ paths: [stream === held ? ".env.production" : "src/model.ts"], lines: 1 });
  await plan(app, cut, oneStep);
  const working = runUntilIdle(app);
  await until(() => world.requests.length === 1);
  await tell(app, cut, cancel);
  await working;
  world.onRun = () => succeeded;
  await plan(app, held, oneStep);
  await plan(app, done, oneStep);
  await runUntilIdle(app);
  clock.advance(2 * MS_PER_DAY);
  await plan(app, late, oneStep);
  await tell(app, late, cancel);
  clock.advance(never - 2 * MS_PER_DAY);
  const left = world.memory.read(folderOf(cut), workOf(cut));
  return { app, world, clock, policy, left };
}

const shelvedIn = (world: Awaited<ReturnType<typeof staged>>["world"]) =>
  [cut, held, late, done].filter((stream) => world.memory.isShelved(stream));

describe("the streams of a project that stopped for long", () => {
  it("are as they should be before any pass: two parked long ago, one lately, one in the trunk", async () => {
    const { app, left } = await staged();
    expect(await statusOf(app, cut)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(await statusOf(app, held)).toMatchObject({ status: "parked", reason: "needs_authorization" });
    expect(await statusOf(app, late)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect((await statusOf(app, done)).status).toBe("merged");
    expect(left).toMatch(/wrote the line 0\n/);
  });

  it("keep their folders for the days of the policy, and give them back once they were parked for longer, whatever for", async () => {
    const { app, world, clock } = await staged();
    expect(await shelveParked(app, TEST_PROJECT)).toEqual({ shelved: [], problems: [] });
    expect(shelvedIn(world)).toEqual([]);

    clock.advance(1);
    expect(await shelveParked(app, TEST_PROJECT)).toEqual({ shelved: [cut, held], problems: [] });
    expect(shelvedIn(world)).toEqual([cut, held]);
    expect(world.memory.filesIn(folderOf(cut))).toBeUndefined();
    // Asked again at the next pass, they are left as they are.
    expect(await shelveParked(app, TEST_PROJECT)).toEqual({ shelved: [cut, held], problems: [] });
    expect(shelvedIn(world)).toEqual([cut, held]);
  });

  it("go on from what their folders held when they are taken up again, or let into the trunk", async () => {
    const { app, world, clock, left } = await staged();
    clock.advance(1);
    await shelveParked(app, TEST_PROJECT);
    expect(shelvedIn(world)).toEqual([cut, held]);

    expect(await app.workspaces.locate(TEST_PROJECT, cut)).toEqual({ stream: cut, path: folderOf(cut) });
    expect(world.memory.read(folderOf(cut), workOf(cut))).toBe(left);
    await tell(app, held, { type: "AuthorizeStream" });
    await tell(app, cut, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect((await statusOf(app, held)).status).toBe("merged");
    expect((await statusOf(app, cut)).status).toBe("merged");
    expect(world.opened).toContain(`reopen ${cut}`);
    expect(shelvedIn(world)).toEqual([]);
  });

  it("never give their folders back when the policy says zero days", async () => {
    const zero = PolicySchema.parse({ ...TEST_POLICY, workspaces: { shelveAfterDays: 0 } });
    const { app, world, clock } = await staged(zero);
    clock.advance(365 * MS_PER_DAY);

    expect(await shelveParked(app, TEST_PROJECT)).toEqual({ shelved: [], problems: [] });
    expect(shelvedIn(world)).toEqual([]);
  });

  it("keep their folders sooner or later as the policy says", async () => {
    const aDay = PolicySchema.parse({ ...TEST_POLICY, workspaces: { shelveAfterDays: 1 } });
    const { app, world } = await staged(aDay);

    expect((await shelveParked(app, TEST_PROJECT)).shelved).toEqual([cut, held]);
    expect(shelvedIn(world)).toEqual([cut, held]);
  });

  it("keep the folder where work of the stream is still under way, and that is said", async () => {
    const { app, world, clock } = await staged();
    clock.advance(1);
    world.left = [{ kind: "gates", ref: { stream: cut, id: EffectIdSchema.parse("left-behind") } }];

    expect(await shelveParked(app, TEST_PROJECT)).toEqual({
      shelved: [held],
      problems: [
        "The workspace of the stream cut-short was not shelved: work of the stream is still under way.",
      ],
    });
    expect(shelvedIn(world)).toEqual([held]);
  });

  it.each([
    ["an error", new Error("A git is at work in it."), "A git is at work in it."],
    ["something that is no error", "busy", "busy"],
  ])(
    "keep the folder that could not be shelved, refused with %s, which is said and keeps no other",
    async (_what, thrown, heard) => {
      const { app, world, clock } = await staged();
      clock.advance(1);
      world.onShelve = (stream) => {
        if (stream === cut) throw thrown;
      };

      expect(await shelveParked(app, TEST_PROJECT)).toEqual({
        shelved: [held],
        problems: [`The workspace of the stream cut-short was not shelved. ${heard}`],
      });
      expect(shelvedIn(world)).toEqual([held]);
    },
  );
});

describe("the folder that the planning of a divided stream made", () => {
  it("is kept for the days of the policy after the division, and then given back as that of a parked stream", async () => {
    const clock = handClock();
    const app = testApplication({ clock, policy: carryingAtMost(1) });
    answerPlanning(app);
    await ask(app, shop);
    clock.advance(MS_PER_DAY);
    await runUntilIdle(app);
    expect((await statusOf(app, shop)).status).toBe("divided");
    expect(app.world.memory.filesIn(folderOf(shop))).toBeDefined();

    clock.advance(never);
    expect(await shelveParked(app, TEST_PROJECT)).toEqual({ shelved: [], problems: [] });
    clock.advance(1);
    expect(await shelveParked(app, TEST_PROJECT)).toEqual({ shelved: [shop], problems: [] });
    expect(app.world.memory.filesIn(folderOf(shop))).toBeUndefined();
  });
});

describe("a boros that dies while it shelves the workspaces of a project", () => {
  it("makes one call outside for each workspace that is due", async () => {
    const { app, clock } = await staged();
    clock.advance(1);
    expect(await callsIn(app, (living) => shelveParked(living, TEST_PROJECT))).toBe(2);
  });

  it.each(everyDeath(2))(
    "at call $atCall, $moment it, loses nothing: the next pass shelves what is left, and every folder comes back as it was",
    async (death) => {
      const { app, world, clock, policy, left } = await staged();
      clock.advance(1);
      const dying = mortal(app, death);
      void shelveParked(dying.app, TEST_PROJECT);
      await dying.died;
      await dying.atRest();

      const next = testApplication({ store: app.store, world, clock, policy, ids: app.ids });
      expect(await shelveParked(next, TEST_PROJECT)).toEqual({ shelved: [cut, held], problems: [] });
      expect(shelvedIn(world)).toEqual([cut, held]);
      await next.workspaces.locate(TEST_PROJECT, cut);
      expect(world.memory.read(folderOf(cut), workOf(cut))).toBe(left);
      await tell(next, held, { type: "AuthorizeStream" });
      await runUntilIdle(next);
      expect((await statusOf(next, held)).status).toBe("merged");
    },
  );
});
