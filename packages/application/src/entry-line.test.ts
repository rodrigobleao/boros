import { EffectIdSchema, EffectSchema, MS_PER_SECOND, PolicySchema, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { streamsBehindFirstInLine, waitsForTurnInLine } from "./entry-line.ts";
import { logOf } from "./log.ts";
import type { PendingEffect } from "./ports.ts";
import { runUntilIdle } from "./run.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "./testing/checked-projects.ts";
import { handClock } from "./testing/clocks.ts";
import {
  ChecksAnsweredByHand,
  entriesInOrder,
  first,
  second,
  workUntilForgeAskedAboutEach,
  workWithRunsHeld,
} from "./testing/entry-line.ts";
import {
  FakeWorld,
  TEST_POLICY,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "./testing/fakes.ts";
import { letWorkSettle, oneStep, plan, statusOf, tell, until } from "./testing/requests.ts";

const FIRST_PAUSE_MS = TEST_POLICY.effectTries.firstPauseSeconds * MS_PER_SECOND;
const origin = { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id };
const pendingOf = (app: TestApplication) => app.store.transaction((tx) => tx.pendingEffects());

function failNextIntegrationOf(app: TestApplication, failing: StreamId): void {
  let failed = false;
  app.world.onIntegrate = (stream) => {
    if (stream !== failing || failed) return undefined;
    failed = true;
    throw new Error("The remote did not answer.");
  };
}

async function firstWaitsForItsNextTry() {
  const clock = handClock();
  const app = testApplication({ clock });
  failNextIntegrationOf(app, first);
  await plan(app, first, oneStep);
  await plan(app, second, oneStep);
  await runUntilIdle(app);
  expect((await statusOf(app, first)).status).toBe("integrating");
  expect((await statusOf(app, second)).status).toBe("integrating");
  return { app, clock };
}

function pendingEffect(id: string, effect: object, stream: StreamId = second): PendingEffect {
  return { id: EffectIdSchema.parse(id), stream, origin, effect: EffectSchema.parse(effect) };
}

describe("the effects that wait for the turn of their stream in the line", () => {
  const head = FakeWorld.commit(7);
  const effects = [
    { kind: "Integrate", ask: 3, head },
    { kind: "RunGates", ask: 3, purpose: "integration" },
    { kind: "AwaitChecks", ask: 3, purpose: "integration" },
    { kind: "RunGates", ask: 3, purpose: "step" },
    { kind: "AwaitChecks", ask: 3, purpose: "step" },
    { kind: "AwaitChecks", ask: 3, purpose: "change" },
    { kind: "AssessChange", ask: 3, head },
    { kind: "Announce", ending: "parked" },
    { kind: "ReadTrunk", commit: head, reading: 1 },
  ];
  const pending = effects.map((effect, index) => pendingEffect(`effect-${index}`, effect));

  it("are those that put it on top of the trunk and check it there, and no other", () => {
    const waiting = pending.filter((each) => waitsForTurnInLine(each, new Set([second])));
    expect(waiting.map(({ id }) => id)).toEqual(["effect-0", "effect-1", "effect-2"]);
  });

  it("are none of a stream that is not behind the first", () => {
    expect(pending.filter((each) => waitsForTurnInLine(each, new Set([first])))).toEqual([]);
  });

  it("stay pending while a notice that an earlier stop left before them is carried out", async () => {
    const { app } = await firstWaitsForItsNextTry();
    await app.store.transaction(async (tx) => {
      const waiting = (await tx.pendingEffects()).filter(({ stream }) => stream === second);
      for (const each of waiting) await tx.completeEffect(each.id);
      const askedAgain = waiting.map(({ effect }) => pendingEffect("asked-after-the-notice", effect));
      await tx.enqueue([pendingEffect("left-notice", { kind: "Announce", ending: "parked" }), ...askedAgain]);
    });
    await runUntilIdle(app);

    const left = (await pendingOf(app)).filter(({ stream }) => stream === second);
    expect(left.map(({ id }) => id)).toEqual(["asked-after-the-notice"]);
    expect(entriesInOrder(app)).toEqual([]);
  });
});

describe("the stream whose integration counts as under way", () => {
  it("is the one whose integration is being carried out, and not one with other work or with work that was given up", async () => {
    const { app } = await firstWaitsForItsNextTry();
    const open = await app.store.transaction(async (tx) => [
      { id: first, ...(await logOf(tx, first)) },
      { id: second, ...(await logOf(tx, second)) },
    ]);
    const notice = pendingEffect("notice", { kind: "Announce", ending: "parked" });
    const pending = [notice, ...(await pendingOf(app))];
    const integration = pending.find(
      ({ stream, effect }) => stream === second && effect.kind === "Integrate",
    );
    if (!integration) throw new Error("The second stream does not wait to be integrated.");
    const behindWith = (effect: PendingEffect["id"]) =>
      streamsBehindFirstInLine(open, pending, new Map([[second, { effect }]]));

    expect(streamsBehindFirstInLine(open, pending, new Map())).toEqual(new Set([second]));
    expect(behindWith(integration.id)).toEqual(new Set([first]));
    expect(behindWith(notice.id)).toEqual(new Set([second]));
    expect(behindWith(EffectIdSchema.parse("given-up"))).toEqual(new Set([second]));
  });

  it("keeps its turn though one created before it becomes ready at the same instant", async () => {
    const checks = new ChecksAnsweredByHand();
    const app = testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE, checks, clock: handClock() });
    const { world } = app;
    const integrationEnds = Promise.withResolvers<void>();
    const ordered: StreamId[] = [];
    const integrate = world.integrate.bind(world);
    world.integrate = async (project, stream, verified) => {
      ordered.push(stream);
      if (stream === second) await integrationEnds.promise;
      return integrate(project, stream, verified);
    };
    const { working } = await workUntilForgeAskedAboutEach(app, checks, [first, second]);
    checks.answerQuestion(1);
    await until(() => ordered.length === 1);
    checks.answerQuestion(0);
    await until(async () => (await statusOf(app, first)).status === "integrating");
    await letWorkSettle();
    expect(ordered).toEqual([second]);

    checks.passAllFromNowOn();
    integrationEnds.resolve();
    await working;
    expect(entriesInOrder(app)).toEqual([second, first]);
  });

  it("is not one whose notice is still being told when it is let in, so that the first is tried again meanwhile", async () => {
    const clock = handClock();
    const onlyTextEntersByItself = PolicySchema.parse({ ...TEST_POLICY, risk: { autonomy: "T0" } });
    const app = testApplication({ clock, policy: onlyTextEntersByItself });
    const { world } = app;
    world.onChange = (stream) => ({ paths: [stream === first ? "README.md" : "src/model.ts"], lines: 1 });
    failNextIntegrationOf(app, first);
    const noticeTold = Promise.withResolvers<void>();
    const noticesBegun: StreamId[] = [];
    const announce = world.announce.bind(world);
    world.announce = async (project, notice) => {
      noticesBegun.push(notice.stream);
      if (notice.stream === second) await noticeTold.promise;
      return announce(project, notice);
    };
    await plan(app, first, oneStep);
    await plan(app, second, oneStep);
    const { working, endRunOf, lookAgain } = workWithRunsHeld(app);
    await endRunOf(first);
    await endRunOf(second);
    await until(() => noticesBegun.includes(second));
    await tell(app, second, { type: "AuthorizeStream" });
    clock.advance(FIRST_PAUSE_MS);
    await lookAgain();
    expect(entriesInOrder(app)).toEqual([first]);
    expect((await statusOf(app, second)).status).toBe("integrating");

    noticeTold.resolve();
    await working;
    expect(entriesInOrder(app)).toEqual([first, second]);
  });

  it("is not one that was cancelled and taken up again while the forge still holds its answer about what was given up", async () => {
    const clock = handClock();
    const checks = new ChecksAnsweredByHand();
    const app = testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE, checks, clock });
    failNextIntegrationOf(app, second);
    const { working, lookAgain } = await workUntilForgeAskedAboutEach(app, checks, [first, second]);
    app.world.memory.repository.land("notes.txt", "from elsewhere\n");
    checks.answerQuestion(0);
    checks.answerQuestion(1);
    await checks.untilAsked(3);
    await tell(app, first, { type: "CancelStream" });
    await lookAgain();
    const [waiting] = (await pendingOf(app)).filter(({ stream }) => stream === second);
    expect(waiting).toMatchObject({ effect: { kind: "Integrate" }, retryAt: clock.now() + FIRST_PAUSE_MS });
    clock.advance(1);
    await tell(app, first, { type: "ResumeStream" });
    clock.advance(FIRST_PAUSE_MS);
    await lookAgain();
    await checks.untilAsked(4);
    checks.answerQuestion(3);
    await until(async () => (await statusOf(app, second)).status === "merged");
    expect(await statusOf(app, first)).toMatchObject({ status: "reverifying", awaits: "checks" });

    checks.passAllFromNowOn();
    await working;
    expect(entriesInOrder(app)).toEqual([second, first]);
  });
});
