import { EffectIdSchema, MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { askTrunk } from "../../gates/ask-trunk.ts";
import { carryOutChecks } from "../../gates/carry-out-gates.ts";
import { dispatch } from "../../service/dispatch.ts";
import { runUntilIdle } from "../../service/run.ts";
import { CALLS_OF_A_STEP, CALLS_UP_TO_THE_OFFER } from "../../testing/calls.ts";
import {
  ChecksWithTrunkReadApart,
  PROJECT_CHECKED_AFTER_EVERY_STEP,
  PROJECT_CHECKED_ONCE_WHOLE,
} from "../../testing/checked-projects.ts";
import { handClock, sequentialIds } from "../../testing/clocks.ts";
import { mortal } from "../../testing/deaths.ts";
import { first } from "../../testing/entry-line.ts";
import { FakeWorld, TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import {
  askForWork,
  books,
  breakTrunk,
  maps,
  openShop,
  policyWith,
  shopWhoseTrunkBreaks,
} from "../../testing/red-trunk.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell, twoSteps } from "../../testing/requests.ts";
import { askThirdFirstAndSecond, commitSent, lastRoundAskedBy, SHOP } from "../../testing/rounds-asked.ts";
import {
  policyWithGates,
  SENDS_IN_ORDER,
  sendingsRecordedIn,
  trunkMovingAtEachPurpose,
  watchOffersToRemote,
} from "../../testing/rounds-recorded.ts";
import { recordChecksSentOnce } from "../record-checks-sent.ts";

async function workToTheTrunk(policy = SENDS_IN_ORDER, project = PROJECT_CHECKED_AFTER_EVERY_STEP) {
  const app = testApplication({ ...trunkMovingAtEachPurpose(), project, policy, clock: handClock() });
  const offers = watchOffersToRemote(app);
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const history = await historyOf(app, stream);
  return { app, offers, history, recorded: sendingsRecordedIn(history) };
}

describe("a round of remote checks, when the policy orders the rounds", () => {
  it("is recorded for a step, a whole change and a stream entering the trunk, each before it is offered", async () => {
    const { app, offers, recorded } = await workToTheTrunk();
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(recorded.map(({ purpose }) => purpose)).toEqual(["step", "change", "integration"]);
    expect(recorded.map(({ commit }) => commit)).toEqual(app.world.candidates.offered);
    expect(new Set(recorded.map(({ round }) => round)).size).toBe(3);
    expect(offers).toHaveLength(3);
    for (const [index, { round, commit, recorded: before, readAsSent }] of offers.entries()) {
      expect(before).toStrictEqual(recorded.slice(0, index + 1));
      expect(before.at(-1)).toMatchObject({ round, commit });
      expect(readAsSent).toEqual([{ round, commit, sentAt: 1_000 }]);
    }
  });

  it("changes nothing else of the log", async () => {
    const { history } = await workToTheTrunk();
    const without = await workToTheTrunk(TEST_POLICY);
    const bodies = history.map(({ body }) => body).filter(({ type }) => type !== "ChecksSent");
    expect(bodies).toStrictEqual(without.history.map(({ body }) => body));
  });

  it("goes out once more under its name after an offer that failed, and is recorded once", async () => {
    const [clock, checks] = [handClock(), new ChecksWithTrunkReadApart()];
    const app = testApplication({
      project: PROJECT_CHECKED_ONCE_WHOLE,
      policy: SENDS_IN_ORDER,
      clock,
      checks,
    });
    const { offer } = app.world;
    const tried: string[] = [];
    app.world.offer = async (project, asking, commit) => {
      tried.push(commit);
      if (tried.length === 1) throw new Error("The remote is away.");
      return offer(project, asking, commit);
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(tried).toHaveLength(1);
    const recorded = sendingsRecordedIn(await historyOf(app, stream));
    expect(recorded).toMatchObject([{ purpose: "change", commit: tried[0] }]);

    clock.advance(MS_PER_MINUTE);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(tried).toEqual([tried[0], tried[0]]);
    expect(checks.judged).toEqual([tried[0]]);
    expect(sendingsRecordedIn(await historyOf(app, stream))).toStrictEqual(recorded);
  });

  it("is not recorded when the remote already passed its files", async () => {
    const app = testApplication({ project: PROJECT_CHECKED_AFTER_EVERY_STEP, policy: SENDS_IN_ORDER });
    await plan(app, stream, twoSteps);
    await runUntilIdle(app);
    const history = await historyOf(app, stream);
    const passed = history.flatMap(({ body }) =>
      body.type === "GatesPassed" && body.remote ? [body.purpose] : [],
    );
    expect(passed).toEqual(["step", "step", "change"]);
    const recorded = sendingsRecordedIn(history);
    expect(recorded.map(({ purpose }) => purpose)).toEqual(["step", "step"]);
    expect(app.world.candidates.offered).toEqual(recorded.map(({ commit }) => commit));
  });

  it("is neither recorded nor sent once its stream was cancelled after its log was read, and ends with no report", async () => {
    const checks = new ChecksWithTrunkReadApart();
    const app = testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE, policy: SENDS_IN_ORDER, checks });
    const { hasFilesPassedByRemoteChecks } = app.world;
    let cancelled = 0;
    app.world.hasFilesPassedByRemoteChecks = async (...asked) => {
      cancelled += 1;
      if (cancelled === 1) await tell(app, stream, { type: "CancelStream" });
      return hasFilesPassedByRemoteChecks(...asked);
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(cancelled).toBe(1);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(sendingsRecordedIn(await historyOf(app, stream))).toEqual([]);
    expect(app.world.candidates.offered).toEqual([]);
    expect(checks.judged).toEqual([]);
    expect(await app.store.transaction((tx) => tx.pendingEffects())).toEqual([]);

    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(sendingsRecordedIn(await historyOf(app, stream)).map(({ commit }) => commit)).toEqual(
      checks.judged,
    );
  });

  it("answers nothing for an ask that its stream no longer waits for", async () => {
    const { app } = await workToTheTrunk();
    const [organization, project] = [PROJECT_CHECKED_ONCE_WHOLE.organization, PROJECT_CHECKED_ONCE_WHOLE.id];
    const asked = { kind: "AwaitChecks", purpose: "change", ask: 5 } as const;
    const pending = {
      id: EffectIdSchema.parse("late"),
      stream,
      origin: { organization, project },
      effect: asked,
    };
    app.world.hasFilesPassedByRemoteChecks = async () => false;
    const offered = app.world.candidates.offered.length;
    expect(await carryOutChecks(app, PROJECT_CHECKED_ONCE_WHOLE, pending, asked)).toBeUndefined();
    expect(app.world.candidates.offered).toHaveLength(offered);
  });

  it("is recorded once for each name and commit, however often it is asked, and one name does not stand for another", async () => {
    const { app } = await askThirdFirstAndSecond();
    const { id, purpose, ask } = await lastRoundAskedBy(app, first);
    const renewed = EffectIdSchema.parse("renewed");
    const [one, other] = [commitSent("a"), commitSent("b")];
    const sendings = [
      { round: id, commit: one },
      { round: renewed, commit: one },
      { round: renewed, commit: other },
    ];
    for (const sending of [...sendings, ...sendings]) {
      const isSent = await recordChecksSentOnce(
        app,
        { stream: first, origin: SHOP },
        { ...sending, purpose, ask },
      );
      expect(isSent).toBe(true);
    }
    expect(sendingsRecordedIn(await historyOf(app, first))).toEqual(
      sendings.map((sending) => ({ type: "ChecksSent", purpose, ...sending })),
    );
  });

  it("goes out as another commit, recorded too, when the trunk moved between a death and the next boros", async () => {
    const parts = {
      store: new MemoryStore(),
      world: new FakeWorld(),
      checks: new ChecksWithTrunkReadApart(),
      project: PROJECT_CHECKED_ONCE_WHOLE,
      policy: SENDS_IN_ORDER,
    };
    const atOffer = { atCall: CALLS_OF_A_STEP + CALLS_UP_TO_THE_OFFER, moment: "before" } as const;
    const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), atOffer);
    await plan(dying.app, stream, oneStep);
    await Promise.race([runUntilIdle(dying.app), dying.died]);
    await dying.atRest();
    const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
    const [before, ...others] = sendingsRecordedIn(await historyOf(survivor, stream));
    expect(others).toEqual([]);
    expect(parts.world.candidates.offered).toEqual([]);
    parts.world.memory.repository.land("notes.txt", "from elsewhere\n");

    const offers = watchOffersToRemote(survivor);
    await runUntilIdle(survivor);
    expect((await statusOf(survivor, stream)).status).toBe("merged");
    const recorded = sendingsRecordedIn(await historyOf(survivor, stream));
    const [sent] = parts.checks.judged;
    expect(sent).not.toBe(before?.commit);
    expect(recorded).toEqual([before, { ...before, commit: sent }]);
    expect(offers[0]?.readAsSent).toMatchObject([{ round: before?.round, commit: sent }]);
  });

  it("has the name of its effect, and a name of its own when it goes out anew after a refused trunk", async () => {
    const policy = policyWith({ gates: { rerunsOnFailure: 0, sendChecksInOrder: true } });
    const { app, checks, project, clock, world } = openShop(shopWhoseTrunkBreaks({ policy }));
    const offers = watchOffersToRemote(app);
    breakTrunk(world);
    await askForWork(app, books, maps);
    const pending = await app.store.transaction((tx) => tx.pendingEffects());
    const awaited = pending.find((each) => each.stream === books);
    if (awaited === undefined) throw new Error("The stream books awaits no round.");
    const roundsRecorded = async () =>
      sendingsRecordedIn(await historyOf(app, books)).map(({ round }) => round);
    const recordedBefore = await roundsRecorded();
    expect(recordedBefore.at(-1)).toBe(awaited.id);

    checks.onChecks = () => ({ kind: "passed" });
    const [red] = await app.store.transaction((tx) => tx.checksOnTrunkOf(awaited.origin));
    if (red?.kind !== "red") throw new Error("The trunk is not red.");
    await askTrunk(app, project, red, red);
    clock.advance(MS_PER_MINUTE);
    await dispatch(app, awaited);
    expect(await roundsRecorded()).toEqual(recordedBefore);
    await dispatch(app, awaited);
    const renewed = EffectIdSchema.parse(app.ids.of(JSON.stringify([awaited.id, 1])));
    expect(await roundsRecorded()).toEqual([...recordedBefore, renewed]);
    const { commit, readAsSent } = offers.at(-1) ?? {};
    expect(readAsSent).toContainEqual({ round: renewed, commit, sentAt: clock.now() });
    expect(readAsSent?.map(({ round }) => round)).not.toContain(awaited.id);
  });
});

describe("a round of remote checks, when the policy does not order the rounds", () => {
  it("leaves the log that it left before, event for event, with the key off or left out", async () => {
    const leftOut = await workToTheTrunk(TEST_POLICY);
    const off = await workToTheTrunk(policyWithGates({ sendChecksInOrder: false }));
    expect(off.history).toStrictEqual(leftOut.history);
    expect(leftOut.offers).toHaveLength(3);
    expect(leftOut.history.map(({ body }) => body.type)).toEqual([
      "StreamPlanned",
      "RunStarted",
      "RunSucceeded",
      "ChecksAwaited",
      "GatesPassed",
      "StepSealed",
      "ChecksAwaited",
      "GatesPassed",
      "ChangeAssessed",
      "StreamRebased",
      "ChecksAwaited",
      "GatesPassed",
      "StreamMerged",
      "TrunkPassed",
    ]);
  });
});
