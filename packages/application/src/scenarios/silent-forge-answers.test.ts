import { InstantSchema, MS_PER_MINUTE, MS_PER_SECOND } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { Closing, giveUpLongWaitsOnClosing } from "../agent/closing.ts";
import { endSilenceOnceForgeAnswers } from "../notifications/silent-forge.ts";
import { runUntilIdle } from "../service/run.ts";
import { tellOneJobWaitsBehindRunning } from "../testing/checks.ts";
import { readStoredWork, startBorosThatCloses } from "../testing/closing-boros.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { first, second } from "../testing/entry-line.ts";
import { ON_SHOP } from "../testing/orders-to-hold-back.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { pauseOn } from "../testing/pauses-given.ts";
import { letWorkSettle, oneStep, plan, statusOf, stream, until } from "../testing/requests.ts";
import {
  LONGEST_PAUSE_MS,
  listWordsToldOfSilence,
  readWhatIsToldOfSilence,
  SILENCE_BEFORE_TOLD_MS,
  StoreNotingSilences,
  wordsOfSilence,
  workUntilSilenceIsTold,
} from "../testing/silence-told.ts";
import {
  CALL_WITHOUT_ANSWER,
  readOnlyPendingEffect,
  readPendingEffects,
  shopAtSilentForge,
  shopSilentAt,
  WAITS_FOR_FORGE,
} from "../testing/silent-forge.ts";
import { RecordedTroubles } from "../testing/troubles.ts";

const IN_THE_TRUNK = { status: "merged", trunk: { verdict: "green" } };

describe.each(WAITS_FOR_FORGE)(
  "a forge that answers again after its silence was told, in $wait",
  (waited) => {
    async function waitUntilSilenceIsTold() {
      const shop = shopSilentAt(waited);
      await plan(shop.app, stream, oneStep);
      await runUntilIdle(shop.app);
      const since = await workUntilSilenceIsTold(shop);
      expect(readWhatIsToldOfSilence(shop.troubles)).toEqual([wordsOfSilence(since)]);
      const asked = shop.checks.judged.length;
      const untilAsked = () => until(() => shop.checks.judged.length > asked);
      return { ...shop, since, untilAsked };
    }

    async function lookWhileChecksRun() {
      const shop = await waitUntilSilenceIsTold();
      const { checks, clock, troubles } = shop;
      const store = new StoreNotingSilences(shop.store);
      const app = giveUpLongWaitsOnClosing({ ...shop.app, store }, new Closing());
      checks.answerAgain();
      checks.holdNext(1);
      clock.advance(LONGEST_PAUSE_MS);
      const working = runUntilIdle(app);
      await shop.untilAsked();
      await until(() => readWhatIsToldOfSilence(troubles)?.length === 0);
      return { ...shop, store, working };
    }

    it("takes the trouble back at the first look that got its answers, while the checks still run, and writes that once", async () => {
      const { app, clock, checks, store, working } = await lookWhileChecksRun();
      const { id, effect, forgeSilence } = await readOnlyPendingEffect(app);
      expect(effect).toMatchObject(waited.effect);
      expect(forgeSilence).toBeUndefined();
      expect((await statusOf(app, stream)).status).toBe(waited.status);
      const notedOfEffect = () => store.noted.filter((each) => each.id === id).map(({ silence }) => silence);
      expect(notedOfEffect()).toEqual([undefined]);

      checks.letGo();
      await working;
      const atFirstLookAndAtTheEnd = [undefined, undefined];
      expect(notedOfEffect()).toEqual(atFirstLookAndAtTheEnd);
      await runPastPauses(app, clock);
      expect(await statusOf(app, stream)).toMatchObject(IN_THE_TRUNK);
    });

    it("counts from its own start when it begins later in a wait that was answered", async () => {
      const shop = await lookWhileChecksRun();
      const { app, clock, checks, troubles, working } = shop;
      clock.advance(10 * MS_PER_MINUTE);
      checks.fallSilentAt(waited.stage);
      checks.letGo();
      await working;
      const since = clock.now();
      expect(await readOnlyPendingEffect(app)).toMatchObject({
        forgeSilence: { since, firstFailure: CALL_WITHOUT_ANSWER },
        retryAt: since + 15 * MS_PER_SECOND,
      });
      expect(readWhatIsToldOfSilence(troubles)).toEqual([]);
      await workUntilSilenceIsTold(shop);
      expect(readWhatIsToldOfSilence(troubles)).toEqual([wordsOfSilence(since)]);
    });

    it("changes nothing for a boros that gave the wait up as it closes", async () => {
      const shop = await waitUntilSilenceIsTold();
      const { app, clock, checks, troubles, since, untilAsked } = shop;
      checks.holdNext(1);
      clock.advance(LONGEST_PAUSE_MS);
      const { beginToClose } = startBorosThatCloses(app);
      await untilAsked();
      await beginToClose();
      const before = await readStoredWork(app);
      expect(before.pending).toMatchObject([{ forgeSilence: { since } }]);

      checks.answerAgain();
      checks.letGo();
      expect(await readStoredWork(app)).toEqual(before);
      expect(readWhatIsToldOfSilence(troubles)).toEqual([wordsOfSilence(since)]);
    });

    it("takes the trouble back also when a pause came meanwhile, which holds back the answer alone", async () => {
      const shop = await waitUntilSilenceIsTold();
      const { app, clock, checks, troubles, untilAsked } = shop;
      checks.holdNext(1);
      clock.advance(LONGEST_PAUSE_MS);
      const working = runUntilIdle(app);
      await untilAsked();
      await pauseOn(app, ON_SHOP);
      const { forgeSilence: _, ...pending } = await readOnlyPendingEffect(app);
      checks.answerAgain();
      checks.letGo();
      await working;
      expect(await readOnlyPendingEffect(app)).toEqual(pending);
      expect(readWhatIsToldOfSilence(troubles)).toEqual([]);
    });
  },
);

describe("a wait for checks at a forge that was never silent", () => {
  it("writes nothing of a silence at its looks, and tells of none", async () => {
    const shop = shopAtSilentForge();
    const store = new StoreNotingSilences(shop.store);
    const app = { ...shop.app, store };
    shop.checks.holdNext(1);
    await plan(app, stream, oneStep);
    const working = runUntilIdle(app);
    await until(() => shop.checks.judged.length === 1);
    await letWorkSettle();
    const { id } = await readOnlyPendingEffect(app);
    shop.checks.letGo();
    await working;
    const atTheEnd = { id, silence: undefined };
    expect(store.noted.filter((each) => each.id === id)).toEqual([atTheEnd]);
    expect(listWordsToldOfSilence(shop.troubles)).toEqual([]);
  });
});

describe("the checks as an effect that met a silence asks them", () => {
  it("still say what the jobs of a commit do", async () => {
    const { app, checks, project } = shopAtSilentForge();
    checks.fallSilentAt("work");
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const asking = endSilenceOnceForgeAnswers(app, await readOnlyPendingEffect(app));
    checks.onJobs = tellOneJobWaitsBehindRunning;
    expect(await asking.checks.readJobsOfCommit(project, app.world.trunk)).toEqual(
      tellOneJobWaitsBehindRunning(app.world.trunk),
    );
    expect(checks.askedForJobs).toEqual([app.world.trunk]);
  });

  it("still list the checks that ran on a schedule", async () => {
    const { app, checks, project } = shopAtSilentForge();
    checks.fallSilentAt("work");
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const asking = endSilenceOnceForgeAnswers(app, await readOnlyPendingEffect(app));
    checks.scheduled.push({ name: "nightly", startedAt: 5, kind: "refused" });
    const week = { names: ["nightly"], since: InstantSchema.parse(0), until: InstantSchema.parse(9) };
    expect(await asking.checks.listScheduledChecks(project, week)).toEqual([
      { kind: "refused", name: "nightly" },
    ]);
  });
});

describe("a forge that answers one stream of a project and not the other", () => {
  async function answerFirstOfTwoSilent(secondIsLaterByMs: number) {
    const shop = shopAtSilentForge({ doesTrunkMove: true });
    const { app, clock, checks, troubles } = shop;
    checks.fallSilentAt("entry");
    await plan(app, first, oneStep);
    await runUntilIdle(app);
    const since = clock.now();
    clock.advance(secondIsLaterByMs);
    checks.fallSilentAt("entry", "work");
    await plan(app, second, oneStep);
    await runUntilIdle(app);
    clock.advance(SILENCE_BEFORE_TOLD_MS - secondIsLaterByMs);
    await runUntilIdle(app);
    expect(readWhatIsToldOfSilence(troubles)).toEqual([wordsOfSilence(since)]);

    checks.fallSilentAt("work");
    checks.holdNext(2);
    clock.advance(LONGEST_PAUSE_MS);
    const working = runUntilIdle(app);
    await letWorkSettle();
    const silent = (await readPendingEffects(app)).filter(({ forgeSilence }) => forgeSilence !== undefined);
    expect(silent.map((each) => each.stream)).toEqual([second]);
    return { ...shop, since, working };
  }

  it("keeps the trouble in the same words until the other one is answered too", async () => {
    const { app, clock, checks, troubles, since, working } = await answerFirstOfTwoSilent(0);
    expect(readWhatIsToldOfSilence(troubles)).toEqual([wordsOfSilence(since)]);
    checks.letGo();
    await working;
    expect((await statusOf(app, first)).status).toBe("merged");
    expect(readWhatIsToldOfSilence(troubles)).toEqual([wordsOfSilence(since)]);

    checks.answerAgain();
    await runPastPauses(app, clock);
    expect(readWhatIsToldOfSilence(troubles)).toEqual([]);
    expect(listWordsToldOfSilence(troubles)).toEqual([wordsOfSilence(since)]);
  });

  it("takes the trouble back when the other one waits for less than the time, and tells it again at its time", async () => {
    const laterByMs = 10 * MS_PER_MINUTE;
    const { app, clock, checks, troubles, since, working } = await answerFirstOfTwoSilent(laterByMs);
    expect(readWhatIsToldOfSilence(troubles)).toEqual([]);
    checks.letGo();
    await working;
    expect(readWhatIsToldOfSilence(troubles)).toEqual([]);

    clock.advance(laterByMs - LONGEST_PAUSE_MS);
    await runUntilIdle(app);
    expect(readWhatIsToldOfSilence(troubles)).toEqual([wordsOfSilence(since + laterByMs)]);
  });
});

describe("the process dying once the forge answers after its silence was told", () => {
  async function openShopSilentForLong() {
    const shop = shopAtSilentForge();
    shop.checks.fallSilentAt("work");
    await plan(shop.app, stream, oneStep);
    await runUntilIdle(shop.app);
    const since = await workUntilSilenceIsTold(shop);
    shop.checks.answerAgain();
    shop.clock.advance(LONGEST_PAUSE_MS);
    return { ...shop, since };
  }

  it("leaves the next boros to tell the same trouble or none, and to end with it taken back, at every call", async () => {
    const lived = await openShopSilentForLong();
    const calls = await callsIn(lived.app, (app) => runPastPauses(app, lived.clock));
    expect(calls).toBeGreaterThan(0);
    const toldByNext = new Set<string>();
    for (const death of everyDeath(calls)) {
      const shop = await openShopSilentForLong();
      const dying = mortal(shop.app, death);
      await Promise.race([runPastPauses(dying.app, shop.clock), dying.died]);
      await dying.atRest();
      const troubles = new RecordedTroubles();
      const next = { ...shop.startBoros("second"), troubles };
      const wasSilent = (await readPendingEffects(next)).some(({ forgeSilence }) => forgeSilence);
      await runPastPauses(next, shop.clock);
      const told = listWordsToldOfSilence(troubles);
      expect(told).toEqual(wasSilent ? [wordsOfSilence(shop.since)] : []);
      for (const words of told) toldByNext.add(words);
      expect(readWhatIsToldOfSilence(troubles)).toEqual([]);
      expect(await statusOf(next, stream)).toMatchObject(IN_THE_TRUNK);
    }
    expect(toldByNext).toEqual(new Set([wordsOfSilence(lived.since)]));
  });
});
