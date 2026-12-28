import { PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handleCommand } from "../../log/handle-command.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { handClock } from "../../testing/clocks.ts";
import {
  ChecksAnsweredByHand,
  entriesInOrder,
  first,
  kindsInLogOf,
  REFUSED_FOR_CERTAIN,
  second,
  third,
  workUntilForgeAskedAboutEach,
} from "../../testing/entry-line.ts";
import { directoryOf, FakeWorld, TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { FakeRecords } from "../../testing/records.ts";
import { fromOwner, letWorkSettle, oneStep, plan, statusOf, tell, until } from "../../testing/requests.ts";

const project = ProjectConfigSchema.parse({
  ...PROJECT_CHECKED_ONCE_WHOLE,
  pullRequests: { repository: "acme/shop" },
});

const policy = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 3 });

function shopWithForgeAnsweredByHand(world = new FakeWorld()) {
  const checks = new ChecksAnsweredByHand();
  const records = new FakeRecords();
  const app = testApplication({ project, policy, checks, records, world });
  return { app, checks, records, repository: world.memory.repository };
}

const statusesOf = (app: ReturnType<typeof testApplication>, streams: readonly StreamId[]) =>
  Promise.all(streams.map(async (id) => (await statusOf(app, id)).status));

const eventsSinceReady = async (app: ReturnType<typeof testApplication>, id: StreamId) => {
  const kinds = await kindsInLogOf(app, id);
  return kinds.slice(kinds.lastIndexOf("ChangeAssessed") + 1);
};

describe("three streams that change different files and are ready to enter at once", () => {
  const created = [first, second, third];
  const ready = [third, first, second];

  async function threeReadyOnTrunkThatMoved() {
    const shop = shopWithForgeAnsweredByHand();
    const work = await workUntilForgeAskedAboutEach(shop.app, shop.checks, created, ready);
    shop.repository.land("notes.txt", "from elsewhere\n");
    return { ...shop, ...work, landed: shop.repository.trunk };
  }

  it("enter in the order they became ready, each rebased once and asked about once on the trunk that the one before it left", async () => {
    const { app, checks, repository, landed, working } = await threeReadyOnTrunkThatMoved();
    checks.passAllFromNowOn();
    await working;

    expect(entriesInOrder(app)).toEqual(ready);
    const states = await Promise.all(ready.map((id) => statusOf(app, id)));
    const entered = states.map((state) => (state.status === "merged" ? state.commit : undefined));
    expect(repository.lineOf(app.world.trunk)).toEqual([FakeWorld.commit(0), landed, ...entered]);
    for (const id of ready) {
      const rebases = (await kindsInLogOf(app, id)).filter((kind) => kind === "StreamRebased");
      expect(rebases).toHaveLength(1);
    }
    const askedOnTheTrunk = checks.judged.slice(ready.length);
    expect(askedOnTheTrunk.map((commit) => repository.filesOf(commit))).toEqual(
      entered.map((commit) => commit && repository.filesOf(commit)),
    );
    expect(checks.trunksRead).toEqual(entered);
  });

  it("wait behind the first while the forge holds its answer about it: not rebased, not asked about, with no record opened and nothing written in their logs", async () => {
    const { app, checks, records, lookAgain, working } = await threeReadyOnTrunkThatMoved();
    const offeredBefore = app.world.candidates.offered.length;
    for (const [question] of ready.entries()) checks.answerQuestion(question);
    await checks.untilAsked(ready.length + 1);
    await lookAgain();

    expect(await statusOf(app, third)).toMatchObject({ status: "reverifying", awaits: "checks" });
    expect(await statusesOf(app, [first, second])).toEqual(["integrating", "integrating"]);
    expect([await eventsSinceReady(app, first), await eventsSinceReady(app, second)]).toEqual([[], []]);
    expect(checks.judged).toHaveLength(ready.length + 1);
    expect(records.asked.map(({ stream }) => stream)).toEqual([third]);
    expect(app.world.candidates.offered.length - offeredBefore).toBe(2);
    const pending = await app.store.transaction((tx) => tx.pendingEffects());
    expect(pending.map(({ stream, effect, retryAt }) => [stream, effect.kind, retryAt])).toEqual([
      [first, "Integrate", undefined],
      [second, "Integrate", undefined],
      [third, "AwaitChecks", 0],
    ]);

    checks.passAllFromNowOn();
    await working;
    expect(entriesInOrder(app)).toEqual(ready);
  });
});

describe("the first of the line, when it leaves the line without entering", () => {
  const waysBackToAnAgent = [
    {
      how: "is refused by the forge on top of the trunk",
      landsOn: "notes.txt",
      refusal: REFUSED_FOR_CERTAIN,
    },
    { how: "clashes with what landed in the trunk", landsOn: `src/${first}.ts`, refusal: undefined },
  ];
  it.each(waysBackToAnAgent)(
    "lets the second enter while a run repairs it when it $how, and then joins again and enters",
    async ({ landsOn, refusal }) => {
      const { app, checks, repository } = shopWithForgeAnsweredByHand();
      const work = await workUntilForgeAskedAboutEach(app, checks, [first, second]);
      repository.land(landsOn, "from elsewhere\n");
      checks.answerQuestion(0);
      checks.answerQuestion(1);
      if (refusal) {
        await checks.untilAsked(3);
        checks.answerQuestion(2, refusal);
      }
      await checks.untilAsked(refusal ? 4 : 3);
      checks.answerQuestion(refusal ? 3 : 2);
      await until(async () => (await statusOf(app, second)).status === "merged");
      expect(await statusOf(app, first)).toMatchObject({ status: "running", attempt: 2 });

      checks.passAllFromNowOn();
      await work.endRunOf(first);
      await work.working;
      expect(entriesInOrder(app)).toEqual([second, first]);
      expect(await statusesOf(app, [first, second])).toEqual(["merged", "merged"]);
    },
  );

  it("lets the second enter as soon as it is cancelled, though the forge still holds its answer about it", async () => {
    const { app, checks, repository } = shopWithForgeAnsweredByHand();
    const { working, lookAgain } = await workUntilForgeAskedAboutEach(app, checks, [first, second]);
    repository.land("notes.txt", "from elsewhere\n");
    checks.answerQuestion(0);
    checks.answerQuestion(1);
    await checks.untilAsked(3);
    await tell(app, first, { type: "CancelStream" });
    await lookAgain();
    expect(checks.judged).toHaveLength(4);
    checks.answerQuestion(3);
    await until(async () => (await statusOf(app, second)).status === "merged");

    checks.passAllFromNowOn();
    await working;
    expect(entriesInOrder(app)).toEqual([second]);
    expect(await statusOf(app, first)).toMatchObject({ status: "parked", reason: "cancelled" });
  });

  it("keeps the second waiting while its integration is tried again, and lets it enter once it is parked", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    app.world.onIntegrate = (stream) => {
      if (stream === first) throw new Error("The remote did not answer.");
      return undefined;
    };
    await plan(app, first, oneStep);
    await plan(app, second, oneStep);
    await runUntilIdle(app);
    expect(await statusesOf(app, [first, second])).toEqual(["integrating", "integrating"]);
    expect(entriesInOrder(app)).toEqual([]);

    await runPastPauses(app, clock);
    expect(await statusOf(app, first)).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(await statusesOf(app, [second])).toEqual(["merged"]);
  });
});

describe("a stream that is cancelled while it waits behind the first of the line", () => {
  it("leaves the line at once with nothing of its integration begun, and joins at the end when it is taken up again", async () => {
    const { app, checks, records, repository } = shopWithForgeAnsweredByHand();
    const { working, lookAgain } = await workUntilForgeAskedAboutEach(app, checks, [first, second, third]);
    repository.land("notes.txt", "from elsewhere\n");
    for (const question of [0, 1, 2]) checks.answerQuestion(question);
    await checks.untilAsked(4);
    expect(await tell(app, second, { type: "CancelStream" })).toMatchObject({ kind: "accepted" });
    await lookAgain();
    expect(await statusOf(app, second)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(await tell(app, second, { type: "ResumeStream" })).toMatchObject({ kind: "accepted" });
    await lookAgain();
    expect(await statusesOf(app, [first, second, third])).toEqual([
      "reverifying",
      "integrating",
      "integrating",
    ]);
    expect(checks.judged).toHaveLength(4);
    expect(records.asked.map(({ stream }) => stream)).toEqual([first]);

    checks.passAllFromNowOn();
    await working;
    expect(entriesInOrder(app)).toEqual([first, third, second]);
  });

  it("never enters the trunk, and the one behind it enters after the first", async () => {
    const { app, checks, repository } = shopWithForgeAnsweredByHand();
    const { working } = await workUntilForgeAskedAboutEach(app, checks, [first, second, third]);
    repository.land("notes.txt", "from elsewhere\n");
    for (const question of [0, 1, 2]) checks.answerQuestion(question);
    await checks.untilAsked(4);
    await tell(app, second, { type: "CancelStream" });

    checks.passAllFromNowOn();
    await working;
    expect(entriesInOrder(app)).toEqual([first, third]);
    expect(await statusesOf(app, [first, second, third])).toEqual(["merged", "parked", "merged"]);
  });
});

describe("a stream that is taken up again on top of the trunk while another is first in the line", () => {
  async function firstStoppedOnTopOfTrunk(awaits: "gates" | "checks") {
    const { app, checks, repository } = shopWithForgeAnsweredByHand();
    const { world } = app;
    const work = await workUntilForgeAskedAboutEach(app, checks, [first, second]);
    repository.land("notes.txt", "from elsewhere\n");
    const gatesEnded = Promise.withResolvers<void>();
    const runRound = world.runRound.bind(world);
    if (awaits === "gates") {
      world.runRound = async (request) => {
        if (request.workspace.stream === first) await gatesEnded.promise;
        return runRound(request);
      };
    }
    checks.answerQuestion(0);
    await until(async () => {
      const state = await statusOf(app, first);
      return state.status === "reverifying" && state.awaits === awaits;
    });
    await letWorkSettle();
    await tell(app, first, { type: "CancelStream" });
    world.runRound = runRound;
    gatesEnded.resolve();
    if (awaits === "checks") checks.answerQuestion(2, REFUSED_FOR_CERTAIN);
    await letWorkSettle();
    return { app, checks, work };
  }

  it.each(["gates", "checks"] as const)(
    "waits for its turn before its %s are asked for again",
    async (awaits) => {
      const { app, checks, work } = await firstStoppedOnTopOfTrunk(awaits);
      const questions = checks.judged.length;
      checks.answerQuestion(1);
      await checks.untilAsked(questions + 1);
      const rounds = app.world.rounds.length;
      await tell(app, first, { type: "ResumeStream" });
      await work.lookAgain();
      expect(await statusOf(app, first)).toMatchObject({ status: "reverifying", awaits });
      expect(app.world.rounds).toHaveLength(rounds);
      expect(checks.judged).toHaveLength(questions + 1);

      checks.passAllFromNowOn();
      await work.working;
      expect(entriesInOrder(app)).toEqual([second, first]);
    },
  );
});

describe("streams of two projects that are ready at once", () => {
  it("are put on top of their trunks and checked at the same time, one of each project", async () => {
    const site = ProjectConfigSchema.parse({ ...PROJECT_CHECKED_ONCE_WHOLE, id: "site" });
    const ofSite = StreamIdSchema.parse("stream-of-the-site");
    const { app: shop, checks, repository } = shopWithForgeAnsweredByHand();
    const app = { ...shop, projects: directoryOf(project, site) };
    await app.store.transaction((tx) =>
      handleCommand(app, tx, fromOwner("plan-the-site", site.id), ofSite, {
        type: "PlanStream",
        intent: "Show the shop",
        plan: oneStep,
      }),
    );
    const { working, lookAgain, endRunOf } = await workUntilForgeAskedAboutEach(app, checks, [first, second]);
    await endRunOf(ofSite);
    await checks.untilAsked(3);
    repository.land("notes.txt", "from elsewhere\n");
    for (const question of [0, 1, 2]) checks.answerQuestion(question);
    await checks.untilAsked(5);
    await lookAgain();

    const onTheTrunk = { status: "reverifying", awaits: "checks" };
    expect(await statusOf(app, first)).toMatchObject(onTheTrunk);
    expect(await statusOf(app, ofSite)).toMatchObject(onTheTrunk);
    expect(await statusesOf(app, [second])).toEqual(["integrating"]);
    expect(checks.judged).toHaveLength(5);

    checks.passAllFromNowOn();
    await working;
    expect(await statusesOf(app, [first, second, ofSite])).toEqual(["merged", "merged", "merged"]);
  });
});
