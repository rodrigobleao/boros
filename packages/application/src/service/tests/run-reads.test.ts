import { InstantSchema, PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { WorkStore, WorkTransaction } from "../../ports.ts";
import { handClock } from "../../testing/clocks.ts";
import { ask, carryingAtMost, shop, threeSteps } from "../../testing/divided.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { oneStep, open, plan, statusOf, tell } from "../../testing/requests.ts";
import { nextWake, runUntilIdle } from "../run.ts";

const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
const named = (name: string) => StreamIdSchema.parse(name);

const stopped = named("stopped-outside");
const held = named("held-by-its-runtime");
const waiting = named("waiting-for-the-same-runtime");
const OPEN = [stopped, held, waiting];

/**
 * When the runtime of these tests takes work again: half an hour after the hand clock starts, within the
 * longest hold of the policy and after the tests, whose clock does not move.
 */
const LATER = InstantSchema.parse(1_000 + 30 * 60_000);

/**
 * A store that notes what is asked of it inside its transactions: each operation by its name, and
 * the stream when it is asked about one. What a pass costs is what it asks, so the tests count
 * that, and no clock is read.
 */
function noting(store: WorkStore): { store: WorkStore; asked: string[] } {
  const asked: string[] = [];
  const noted = (tx: WorkTransaction): WorkTransaction =>
    new Proxy(tx, {
      get(target, name) {
        const member: unknown = Reflect.get(target, name);
        if (typeof member !== "function") return member;
        return (...given: unknown[]) => {
          const about = given.filter((each) => typeof each === "string");
          asked.push([String(name), ...about].join(" "));
          return member.apply(target, given);
        };
      },
    });
  return {
    asked,
    store: { transaction: (work) => store.transaction((tx) => work(noted(tx))), close: () => store.close() },
  };
}

/** Streams that are over and that nothing takes up again: in the trunk, and cancelled. */
async function end(app: TestApplication, merged: number, cancelled: number, round: string): Promise<void> {
  for (let each = 0; each < merged; each++) await plan(app, named(`${round}-merged-${each}`), oneStep);
  await runUntilIdle(app);
  for (let each = 0; each < cancelled; each++) {
    await plan(app, named(`${round}-cancelled-${each}`), oneStep);
    await tell(app, named(`${round}-cancelled-${each}`), cancel);
  }
  await runUntilIdle(app);
}

/**
 * An installation with this many streams that ended and three that are open: one that stopped for
 * a reason outside its work, one whose runtime refused it until later, and one that waits for that
 * same runtime. Nothing is left to do now in any of them.
 */
async function installation(merged: number, cancelled: number) {
  const store = new MemoryStore();
  const clock = handClock();
  const app = testApplication({ store, clock });
  await end(app, merged, cancelled, "first");

  app.world.onIntegrate = () => {
    throw new Error("The remote did not answer.");
  };
  await plan(app, stopped, oneStep);
  // Its effect is tried again after each pause of the policy before the stream stops for it.
  await runPastPauses(app, clock);
  app.world.onRun = () => ({ kind: "postponed", until: LATER, why: "Out of quota." });
  await plan(app, held, oneStep);
  await runUntilIdle(app);
  await plan(app, waiting, oneStep);
  await runUntilIdle(app);

  expect(await statusOf(app, stopped)).toMatchObject({ status: "parked", reason: "effect_failed" });
  expect(await statusOf(app, held)).toMatchObject({ status: "ready", hold: { until: LATER } });
  expect(await statusOf(app, waiting)).toMatchObject({ status: "ready", hold: undefined });
  return app;
}

/** What boros asks of the store when it works until nothing is left to do now, and then asks when to wake. */
async function askedByAPass(app: TestApplication): Promise<string[]> {
  const { store, asked } = noting(app.store);
  const watched = { ...app, store };
  await runUntilIdle(watched);
  expect(await nextWake(watched)).toBeDefined();
  return asked;
}

const eventsReadOf = (asked: readonly string[]): StreamId[] =>
  asked.filter((each) => each.startsWith("eventsOf ")).map((each) => named(each.slice("eventsOf ".length)));

describe("what a pass of the work reads", () => {
  it("is the events of the open streams, and of no stream that ended", async () => {
    const app = await installation(12, 5);
    expect(await app.store.transaction((tx) => tx.streams())).toHaveLength(12 + 5 + OPEN.length);

    const asked = await askedByAPass(app);

    expect(new Set(eventsReadOf(asked))).toEqual(new Set(OPEN));
    expect(asked).toContain("openStreams");
    expect(asked).toContain("pendingEffects");
    expect(asked.filter((each) => each === "streams" || each.startsWith("streamsOf"))).toEqual([]);
  });

  it("is the same whatever the number of streams that ended before", async () => {
    const few = await askedByAPass(await installation(1, 0));
    const many = await askedByAPass(await installation(40, 25));
    expect(few.length).toBeGreaterThan(0);
    expect(many).toEqual(few);
  });

  it("does not change when more streams end, in the same installation", async () => {
    const app = await installation(3, 2);
    const before = await askedByAPass(app);

    // The runtime takes no work until later, so what ends meanwhile is what its owner gives up.
    await end(app, 0, 30, "second");
    expect(await app.store.transaction((tx) => tx.streams())).toHaveLength(3 + 2 + OPEN.length + 30);

    expect(await askedByAPass(app)).toEqual(before);
  });

  it("grows with the streams that are open, which is what it is for", async () => {
    const app = await installation(3, 2);
    const before = eventsReadOf(await askedByAPass(app));
    await plan(app, named("one-more-waiting"), oneStep);
    const after = eventsReadOf(await askedByAPass(app));
    expect(new Set(after)).toEqual(new Set([...OPEN, named("one-more-waiting")]));
    expect(after.length).toBeGreaterThan(before.length);
  });
});

describe("what making a plan and recording it read", () => {
  const streamsRead = (asked: readonly string[]) => asked.filter((each) => each === "streamsOf");

  it("is the streams of the project, once to record a request with its steps, and once for the brief and once to record a plan that boros made", async () => {
    const app = testApplication({});
    await end(app, 2, 1, "earlier");
    const { store, asked } = noting(app.store);
    const watched = { ...app, store };

    await plan(watched, named("brings-its-steps"), oneStep);
    expect(streamsRead(asked)).toHaveLength(1);
    expect(eventsReadOf(asked)).toContain("earlier-merged-1");

    await open(watched, named("planned-by-boros"));
    expect(streamsRead(asked)).toHaveLength(1);
    await runUntilIdle(watched);
    expect(await statusOf(app, named("planned-by-boros"))).toMatchObject({ status: "merged" });
    expect(streamsRead(asked)).toHaveLength(1 + 2);
  });

  it("is the streams of the project once for the brief of each planning that gave no plan, which records none", async () => {
    const app = testApplication({});
    app.world.onPlan = () => ({ kind: "failed", why: "the planner crashed" });
    const { store, asked } = noting(app.store);
    const watched = { ...app, store };
    await open(watched, named("never-planned"));
    await runUntilIdle(watched);
    expect(await statusOf(app, named("never-planned"))).toMatchObject({ reason: "planning_failed" });
    const plannings = app.world.requests.filter(({ purpose }) => purpose === "plan");
    expect(plannings.length).toBeGreaterThan(0);
    expect(streamsRead(asked)).toHaveLength(plannings.length);
  });
});

describe("what is read to name the parts of a plan", () => {
  const namesLookedFor = (asked: readonly string[]) =>
    eventsReadOf(asked).filter((stream) => stream.startsWith(`${shop}-`));

  it.each([
    { what: "under a policy with no limit", limit: undefined },
    { what: "at the limit of the policy", limit: threeSteps.length },
  ])("is nothing for a plan $what, which one stream carries", async ({ limit }) => {
    const app = testApplication({ policy: carryingAtMost(limit) });
    const { store, asked } = noting(app.store);
    const watched = { ...app, store };
    await ask(watched, shop, { steps: threeSteps });
    await runUntilIdle(watched);
    expect(await statusOf(app, shop)).toMatchObject({ status: "merged" });
    expect(namesLookedFor(asked)).toEqual([]);
    expect(asked).not.toContain("streams");
  });

  it("is nothing for a new plan of what is left, which is never divided", async () => {
    const oneAttempt = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });
    const app = testApplication({ policy: carryingAtMost(1, oneAttempt) });
    app.world.onRun = ({ instructions }) =>
      instructions === oneStep[0]?.instructions
        ? { kind: "failed", why: "it does not build" }
        : { kind: "succeeded", summary: "done" };
    app.world.onReplan = () => ({ steps: threeSteps.slice(1), assumptions: [] });
    const { store, asked } = noting(app.store);
    const watched = { ...app, store };
    await ask(watched, shop, { steps: oneStep });
    await runUntilIdle(watched);
    expect(app.world.log).toContain("replan shop");
    expect(await statusOf(app, shop)).toMatchObject({ status: "merged" });
    expect(namesLookedFor(asked)).toEqual([]);
  });

  it("is the streams that would have the names, and never the list of every stream, which grows with each one that ended", async () => {
    const readBesideStreamsThatEnded = async (ended: number) => {
      const app = testApplication({ policy: carryingAtMost(1) });
      await end(app, ended, 0, "earlier");
      const { store, asked } = noting(app.store);
      const watched = { ...app, store };
      await ask(watched, shop, { steps: threeSteps });
      expect(await statusOf(app, shop)).toMatchObject({ status: "divided" });
      const looked = namesLookedFor(asked);
      await runUntilIdle(watched);
      expect(asked).not.toContain("streams");
      return looked;
    };
    const few = await readBesideStreamsThatEnded(1);
    expect(new Set(few)).toEqual(new Set([named("shop-1"), named("shop-2"), named("shop-3")]));
    expect(await readBesideStreamsThatEnded(30)).toEqual(few);
  });
});
