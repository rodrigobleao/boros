import { EffectIdSchema, EffectSchema, MINUTES_PER_HOUR, MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { originOfProject } from "../project/origin-of-project.ts";
import { runUntilIdle } from "../service/run.ts";
import type { TestApplication } from "../testing/fakes.ts";
import { ON_SHOP } from "../testing/orders-to-hold-back.ts";
import { runPastPauses, workOverPausesFor } from "../testing/pauses.ts";
import { expectNothingGoesOn, liftPauseOn, pauseOn, readWhatPauseKeeps } from "../testing/pauses-given.ts";
import {
  historyOf,
  letWorkSettle,
  oneStep,
  plan,
  statusOf,
  stream,
  tell,
  until,
} from "../testing/requests.ts";
import {
  readOnlyPendingEffect,
  readPendingEffects,
  shopAtSilentForge,
  shopSilentAt,
  WAITS_FOR_FORGE,
} from "../testing/silent-forge.ts";
import { endStopOfQueue, stopQueue } from "../testing/stopped-queues.ts";

const HOUR_MS = MINUTES_PER_HOUR * MS_PER_MINUTE;
const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;

const countedOf = async (app: TestApplication) => (await readWhatPauseKeeps(app)).failures;

describe.each(WAITS_FOR_FORGE)("$wait, held back while the forge gives no answer", (waited) => {
  const isInTheTrunk = { status: "merged", trunk: { verdict: "green" } };

  it("asks nothing under a pause, and goes on after it", async () => {
    const { app, clock, checks } = shopSilentAt(waited);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    await pauseOn(app, ON_SHOP);
    await expectNothingGoesOn(app);
    clock.advance(HOUR_MS);
    await expectNothingGoesOn(app);
    expect(checks.failedReads).toHaveLength(1);

    checks.answerAgain();
    await liftPauseOn(app, ON_SHOP);
    await runPastPauses(app, clock);
    expect(await statusOf(app, stream)).toMatchObject(isInTheTrunk);
  });

  it("goes on reading under a stopped queue, which holds back no wait for the forge", async () => {
    const { app, clock, checks } = shopSilentAt(waited);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    await stopQueue(app, waited.project);
    const before = await historyOf(app, stream);
    await workOverPausesFor(app, clock, HOUR_MS);
    expect(checks.failedReads.length).toBeGreaterThan(3);
    expect(await historyOf(app, stream)).toEqual(before);

    checks.answerAgain();
    await endStopOfQueue(app, waited.project);
    await runPastPauses(app, clock);
    expect(await statusOf(app, stream)).toMatchObject(isInTheTrunk);
  });
});

describe("a stream that is told something while the forge gives no answer", () => {
  it.each(WAITS_FOR_FORGE.filter(({ stage }) => stage !== "trunk"))(
    "is cancelled at once in $wait, and the forge is asked no more",
    async (waited) => {
      const { app, clock, checks } = shopSilentAt(waited);
      await plan(app, stream, oneStep);
      await runUntilIdle(app);
      await tell(app, stream, cancel);
      await workOverPausesFor(app, clock, HOUR_MS);
      expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
      expect(checks.failedReads).toHaveLength(1);
      expect(await readPendingEffects(app)).toEqual([]);
    },
  );

  const readUnderWay = async () => {
    const shop = shopAtSilentForge();
    const { app, checks } = shop;
    checks.fallSilentAt("work");
    checks.holdNext(1);
    await plan(app, stream, oneStep);
    const working = runUntilIdle(app);
    await until(() => checks.judged.length === 1);
    return { ...shop, working };
  };

  it("stays cancelled when the read under way fails after that", async () => {
    const { app, clock, checks, working } = await readUnderWay();
    await tell(app, stream, cancel);
    checks.letGo();
    await working;
    await workOverPausesFor(app, clock, HOUR_MS);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(checks.failedReads).toHaveLength(1);
    expect(await readPendingEffects(app)).toEqual([]);
  });

  it("records nothing of a read under way that fails after a pause came, and reads at once after it", async () => {
    const { app, checks, working } = await readUnderWay();
    await pauseOn(app, ON_SHOP);
    const before = await readWhatPauseKeeps(app);
    checks.letGo();
    await letWorkSettle();
    await working;
    expect(await readWhatPauseKeeps(app)).toEqual(before);
    expect(before.pending[0]).not.toHaveProperty("forgeSilence");

    checks.answerAgain();
    await liftPauseOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("an effect that meets a silent forge and that no stream waits for", () => {
  async function replaceWaitWith(stage: "work" | "trunk", effectInstead: object) {
    const shop = shopAtSilentForge();
    const { app, checks } = shop;
    checks.fallSilentAt(stage);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const before = await historyOf(app, stream);
    const { forgeSilence: _, retryAt: _due, ...pending } = await readOnlyPendingEffect(app);
    const effect = EffectSchema.parse(effectInstead);
    await app.store.transaction(async (tx) => {
      await tx.completeEffect(pending.id);
      await tx.enqueue([{ ...pending, id: EffectIdSchema.parse("unwanted"), effect }]);
    });
    checks.fallSilentAt("work", "trunk");
    return { ...shop, before };
  }

  it.each([
    { of: "of another ask", stage: "work" },
    { of: "for a stream that is in the trunk", stage: "trunk" },
  ] as const)("is given up after three tries when it awaits checks $of", async ({ stage }) => {
    const shop = await replaceWaitWith(stage, { kind: "AwaitChecks", purpose: "change", ask: 99 });
    const { app, clock, checks, before } = shop;
    await runUntilIdle(app);
    expect(await countedOf(app)).toEqual([1]);
    expect(await readOnlyPendingEffect(app)).not.toHaveProperty("forgeSilence");
    await runPastPauses(app, clock);
    expect(checks.failedReads).toHaveLength(1 + 3);
    expect(await readPendingEffects(app)).toEqual([]);
    expect(await historyOf(app, stream)).toEqual(before);
  });

  it.each([
    { of: "of another number", stage: "trunk", reading: 2 },
    { of: "for a stream that is not in the trunk", stage: "work", reading: 1 },
  ] as const)("ends at once, and quietly, when it is a reading of the trunk $of", async (unwanted) => {
    const { stage, reading } = unwanted;
    const commit = "a".repeat(40);
    const shop = await replaceWaitWith(stage, { kind: "ReadTrunk", commit, reading });
    const { app, checks, troubles, before } = shop;
    await runUntilIdle(app);
    expect(checks.failedReads).toHaveLength(2);
    expect(await readPendingEffects(app)).toEqual([]);
    expect(await historyOf(app, stream)).toEqual(before);
    expect(troubles.told).toEqual([]);
  });

  it("ends at once, and quietly, when it reads a trunk that was read before boros died", async () => {
    const { app, checks, troubles, project } = shopAtSilentForge();
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const before = await historyOf(app, stream);
    const effect = { kind: "ReadTrunk", commit: app.world.trunk, reading: 1 } as const;
    const again = {
      id: EffectIdSchema.parse("read-again"),
      stream,
      origin: originOfProject(project),
      effect,
    };
    await app.store.transaction((tx) => tx.enqueue([again]));
    checks.fallSilentAt("trunk");
    await runUntilIdle(app);
    expect(checks.failedReads).toHaveLength(1);
    expect(await readPendingEffects(app)).toEqual([]);
    expect(await historyOf(app, stream)).toEqual(before);
    expect(troubles.told).toEqual([]);
  });
});
