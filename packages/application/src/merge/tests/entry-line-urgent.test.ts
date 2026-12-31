import { MS_PER_SECOND, PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { LogOfStream } from "../../log/named-streams.ts";
import { streamsOf } from "../../service/front.ts";
import { runUntilIdle } from "../../service/run.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { handClock, sequentialIds } from "../../testing/clocks.ts";
import { ask, askOneStepAfter, carryingAtMost, firstPart, shop, threeSteps } from "../../testing/divided.ts";
import {
  ChecksAnsweredByHand,
  entriesInOrder,
  first,
  second,
  third,
  workUntilForgeAskedAboutEach,
} from "../../testing/entry-line.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { letWorkSettle, oneStep, plan, statusOf, until } from "../../testing/requests.ts";
import { sayUrgency } from "../../testing/urgency.ts";
import { positionsInEntryLine } from "../entry-line.ts";

const FIRST_PAUSE_MS = TEST_POLICY.effectTries.firstPauseSeconds * MS_PER_SECOND;
const waiter = StreamIdSchema.parse("waits-for-the-third");

async function lineOfStreams(app: TestApplication, streams: readonly LogOfStream[]): Promise<string[]> {
  const positions = await positionsInEntryLine(app, streams);
  return [...positions].toSorted(([, one], [, other]) => one.position - other.position).map(([id]) => id);
}

async function lineShownOf(app: TestApplication, project = TEST_PROJECT): Promise<string[]> {
  return lineOfStreams(app, await streamsOf(app, project));
}

async function firstWaitsForItsNextTry(policy = TEST_POLICY) {
  const clock = handClock();
  const app = testApplication({ clock, policy });
  let failed = false;
  app.world.onIntegrate = () => {
    if (failed) return undefined;
    failed = true;
    throw new Error("The remote did not answer.");
  };
  for (const id of [first, second]) await plan(app, id, oneStep);
  const goOn = async () => {
    clock.advance(FIRST_PAUSE_MS);
    await runUntilIdle(app);
  };
  return { app, goOn };
}

describe("an urgent stream that is ready to enter the trunk", () => {
  it("enters right after the first, which waits for its next try, and is shown there", async () => {
    const { app, goOn } = await firstWaitsForItsNextTry();
    await plan(app, third, oneStep);
    await runUntilIdle(app);
    expect(await lineShownOf(app)).toEqual([first, second, third]);

    await sayUrgency(app, third, true);
    expect(await lineShownOf(app)).toEqual([first, third, second]);
    await goOn();
    expect(entriesInOrder(app)).toEqual([first, third, second]);
  });

  it("takes along the one that it waits for, until the word is taken back", async () => {
    const { app, goOn } = await firstWaitsForItsNextTry();
    await plan(app, third, oneStep);
    await askOneStepAfter(app, waiter, [third]);
    await runUntilIdle(app);
    await sayUrgency(app, waiter, true);
    expect(await lineShownOf(app)).toEqual([first, third, second]);
    await sayUrgency(app, waiter, false);
    expect(await lineShownOf(app)).toEqual([first, second, third]);

    await sayUrgency(app, waiter, true);
    await goOn();
    expect(entriesInOrder(app)).toEqual([first, third, second, waiter]);
  });

  it("is also a part of one that was divided, of which it was said after the division", async () => {
    const { app, goOn } = await firstWaitsForItsNextTry(carryingAtMost(1));
    await ask(app, shop, { steps: threeSteps.slice(0, 2) });
    await runUntilIdle(app);
    expect(await lineShownOf(app)).toEqual([first, second, firstPart]);
    await sayUrgency(app, shop, true);
    expect(await lineShownOf(app)).toEqual([first, firstPart, second]);
    await goOn();
    expect(entriesInOrder(app).slice(0, 2)).toEqual([first, firstPart]);
  });

  it("is shown in the same place when the divided stream is not among the ones that are given", async () => {
    const { app } = await firstWaitsForItsNextTry(carryingAtMost(1));
    await ask(app, shop, { steps: threeSteps.slice(0, 2) });
    await runUntilIdle(app);
    await sayUrgency(app, shop, true);
    const withoutDivided = (await streamsOf(app, TEST_PROJECT)).filter(({ id }) => id !== shop);
    expect(await lineOfStreams(app, withoutDivided)).toEqual([first, firstPart, second]);
  });
});

const THREE_PLACES = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 3 });

function threeStreamsCheckedByHand() {
  const checks = new ChecksAnsweredByHand();
  const parts = { project: PROJECT_CHECKED_ONCE_WHOLE, checks, clock: handClock(), policy: THREE_PLACES };
  return { checks, parts, app: testApplication(parts) };
}

const isIntegrating = async (app: TestApplication, id: StreamId) =>
  (await statusOf(app, id)).status === "integrating";

describe("the stream whose entry is under way when another is said to be urgent", () => {
  it("is not disturbed while it is checked on top of the trunk, and the urgent one is the next", async () => {
    const { app, checks } = threeStreamsCheckedByHand();
    const { working } = await workUntilForgeAskedAboutEach(app, checks, [first, second, third]);
    app.world.memory.repository.land("notes.txt", "from elsewhere\n");
    for (const question of [0, 1, 2]) checks.answerQuestion(question);
    await checks.untilAsked(4);
    await until(() => isIntegrating(app, third));
    await sayUrgency(app, third, true);
    await letWorkSettle();
    expect(await statusOf(app, first)).toMatchObject({ status: "reverifying", awaits: "checks" });
    expect(await lineShownOf(app, PROJECT_CHECKED_ONCE_WHOLE)).toEqual([first, third, second]);

    checks.passAllFromNowOn();
    await working;
    expect(entriesInOrder(app)).toEqual([first, third, second]);
  });

  it("is still the first for the boros that takes the place of the one that began it and died", async () => {
    const { app: dying, checks, parts } = threeStreamsCheckedByHand();
    const { world, store } = dying;
    const ordered: StreamId[] = [];
    const integrate = world.integrate.bind(world);
    world.integrate = (_project, stream) => {
      ordered.push(stream);
      return new Promise(() => {});
    };
    await workUntilForgeAskedAboutEach(dying, checks, [first, second, third]);
    checks.answerQuestion(0);
    await until(() => ordered.length === 1);
    for (const question of [1, 2]) checks.answerQuestion(question);
    await until(() => isIntegrating(dying, third));
    await until(() => isIntegrating(dying, second));
    await sayUrgency(dying, third, true);
    await letWorkSettle();
    expect(ordered).toEqual([first]);

    world.integrate = integrate;
    checks.passAllFromNowOn();
    const next = testApplication({ ...parts, store, world, ids: sequentialIds("next") });
    await runUntilIdle(next);
    expect(entriesInOrder(next)).toEqual([first, third, second]);
  });
});
