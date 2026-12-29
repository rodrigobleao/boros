import { MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { Closing, giveUpLongWaitsOnClosing } from "../agent/closing.ts";
import { TRUNK_LOOK_INTERVAL_MS } from "../gates/wait-for-trunk.ts";
import { nextWake, runUntilIdle } from "../service/run.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { testApplication } from "../testing/fakes.ts";
import {
  askForWork,
  BUILD,
  books,
  breakTrunk,
  countRefusals,
  maps,
  openShop,
  policyWith,
  prices,
  shopWhoseTrunkBreaks,
  trunksAsked,
  workAfter,
} from "../testing/red-trunk.ts";
import { oneStep, plan, statusOf, until } from "../testing/requests.ts";
import { RecordedTroubles } from "../testing/troubles.ts";

const ORIGIN = { organization: openShop().project.organization, project: openShop().project.id };

describe("a trunk that moves while it is asked whether it is red", () => {
  it("is not waited for: the change goes on top of the new one at once, and costs the stream nothing", async () => {
    const { app, world, checks } = openShop();
    breakTrunk(world);
    checks.beforeAnswer = (commit) => {
      if (world.trunkOffers.commits.includes(commit)) world.memory.repository.land(BUILD, "works again\n");
    };
    await askForWork(app, books, maps);
    expect((await statusOf(app, maps)).status).toBe("merged");
    expect(await countRefusals(app, books, maps)).toEqual([1, 0]);
  });

  it("counts the refusal of a change that clashes with the trunk that moved", async () => {
    const policy = policyWith({ maxAttemptsPerStep: 1, replan: { times: 0 } });
    const { app, world, checks } = openShop(shopWhoseTrunkBreaks({ policy }));
    breakTrunk(world);
    checks.beforeAnswer = (commit) => {
      if (world.trunkOffers.commits.includes(commit))
        world.memory.repository.land(`src/${maps}.ts`, "from elsewhere\n");
    };
    await askForWork(app, books, maps);
    expect(await countRefusals(app, books, maps)).toEqual([1, 1]);
  });
});

describe("the wait for a red trunk", () => {
  it("goes on waiting when the remote cannot be read, however often, and says so", async () => {
    const parts = shopWhoseTrunkBreaks();
    const { world, clock } = parts;
    const troubles = new RecordedTroubles();
    const app = testApplication({ ...parts, troubles });
    breakTrunk(world);
    await askForWork(app, books, maps);
    const { trunkHead } = world;
    world.trunkHead = async () => {
      throw new Error("The remote is away.");
    };
    for (let look = 0; look < 5; look++) await workAfter({ app, clock }, TRUNK_LOOK_INTERVAL_MS);
    expect((await statusOf(app, maps)).status).toBe("checking");
    const about = "the trunk of the project shop that streams wait for";
    expect(troubles.lastToldOf(about)).toEqual([
      `${about} could not be read, and is read again: The remote is away.`,
    ]);
    expect(troubles.kindOfEachSubject.get(about)).toBe("ended");

    world.trunkHead = trunkHead;
    world.memory.repository.land(BUILD, "works again\n");
    await workAfter({ app, clock }, TRUNK_LOOK_INTERVAL_MS);
    expect((await statusOf(app, maps)).status).toBe("merged");
    expect(troubles.lastToldOf(about)).toEqual([]);
  });

  it("wakes the work at the next look, and at the question that comes before it", async () => {
    const shop = openShop(
      shopWhoseTrunkBreaks({ policy: policyWith({ effectTries: { firstPauseSeconds: 1 } }) }),
    );
    const { app, world, clock, policy } = shop;
    breakTrunk(world);
    await askForWork(app, books, maps);
    expect(await nextWake(app)).toBe(clock.now() + TRUNK_LOOK_INTERVAL_MS);

    const pace = policy.revisit.afterMinutes * MS_PER_MINUTE;
    await workAfter(shop, pace - 1);
    expect(await nextWake(app)).toBe(clock.now() + 1);
  });

  it("asks the forge about one commit when two streams wait for the same answer, and keeps the first of the two", async () => {
    const parts = shopWhoseTrunkBreaks({ policy: policyWith({ maxConcurrentStreams: 3 }) });
    const { world, checks, clock } = parts;
    const app = testApplication(parts);
    breakTrunk(world);
    const answers = [Promise.withResolvers<void>(), Promise.withResolvers<void>()] as const;
    let asked = 0;
    checks.beforeAnswer = (commit) =>
      world.trunkOffers.commits.includes(commit) ? answers[asked++]?.promise : undefined;
    await askForWork(app, prices);
    for (const stream of [books, maps]) await plan(app, stream, oneStep);
    const working = runUntilIdle(app);
    await until(() => asked === 2);
    const foundAt = clock.now();
    const readChecks = () => app.store.transaction((tx) => tx.checksOnTrunkOf(ORIGIN));
    answers[0].resolve();
    await until(async () => (await readChecks()).length > 0);
    clock.advance(1);
    answers[1].resolve();
    await working;

    expect(trunksAsked(app)).toBe(1);
    const kept = await readChecks();
    expect(kept).toMatchObject([
      { kind: "red", trunk: world.trunk, gate: "verify", timesAsked: 1, foundAt, askedAt: foundAt },
    ]);
    expect(kept[0]?.waiting).toHaveLength(2);
  });

  it("keeps the instant the trunk was found red through each new answer, so a stream asked for since is never made to wait", async () => {
    const shop = openShop();
    const { app, world, clock, policy } = shop;
    breakTrunk(world);
    await askForWork(app, books, maps);
    const foundAt = clock.now();
    await workAfter(shop, 1);
    clock.advance(policy.revisit.afterMinutes * MS_PER_MINUTE);
    await runUntilIdle(app);
    const [kept] = await app.store.transaction((tx) => tx.checksOnTrunkOf(ORIGIN));
    expect(kept).toMatchObject({ kind: "red", timesAsked: 2, foundAt, askedAt: clock.now() });
  });

  it("is given up when boros closes while the trunk is asked, records nothing of it, and the next boros asks about the same commit", async () => {
    const parts = shopWhoseTrunkBreaks();
    const { world, checks } = parts;
    breakTrunk(world);
    const isTrunk = (commit: string) => world.trunkOffers.commits.some((offered) => offered === commit);
    checks.beforeAnswer = (commit) => (isTrunk(commit) ? new Promise<void>(() => {}) : undefined);
    const closing = new Closing();
    const app = giveUpLongWaitsOnClosing(testApplication(parts), closing);
    for (const stream of [books, maps]) await plan(testApplication(parts), stream, oneStep);
    const working = runUntilIdle(app);
    await until(() => world.trunkOffers.commits.length > 0);
    closing.beginClosing();
    await working;
    expect(await app.store.transaction((tx) => tx.checksOnTrunkOf(ORIGIN))).toEqual([]);

    checks.beforeAnswer = () => {};
    const next = testApplication({ ...parts, ids: sequentialIds("next") });
    await runUntilIdle(next);
    expect((await statusOf(next, maps)).status).toBe("checking");
    expect(await countRefusals(next, maps)).toEqual([0]);
    expect(trunksAsked(next)).toBe(1);
  });
});
