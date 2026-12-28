import { InstantSchema, MS_PER_MINUTE, PolicySchema, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { handNews } from "../../testing/beside-lasting-run.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { handClock } from "../../testing/clocks.ts";
import { DONE } from "../../testing/endings.ts";
import {
  ChecksAnsweredByHand,
  entriesInOrder,
  first,
  further,
  REFUSED_FOR_CERTAIN,
  second,
  third,
  workUntilForgeAskedAboutEach,
} from "../../testing/entry-line.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { letWorkSettle, oneStep, plan, statusOf, tell, until } from "../../testing/requests.ts";
import { handWakeTimers } from "../../testing/wake-timers.ts";

const project = PROJECT_CHECKED_ONCE_WHOLE;
const PAUSE_SECONDS = 600;
const PAUSE_MS = 10 * MS_PER_MINUTE;
const HOLD_MS = 5 * MS_PER_MINUTE;
const SHORT_DISK = { kind: "short", freeBytes: 0 } as const;

const policyWithPlaces = (maxConcurrentStreams: number) =>
  PolicySchema.parse({
    ...TEST_POLICY,
    maxConcurrentStreams,
    effectTries: { firstPauseSeconds: PAUSE_SECONDS, maxPauseSeconds: PAUSE_SECONDS },
  });

const statusesOf = (app: TestApplication, streams: readonly StreamId[]) =>
  Promise.all(streams.map(async (id) => (await statusOf(app, id)).status));

function postponeRunsOnceOf(app: TestApplication, postponed: StreamId, untilMs: number): void {
  let refused = false;
  app.world.onRun = ({ workspace }) => {
    if (workspace.stream !== postponed || refused) return DONE;
    refused = true;
    return { kind: "postponed", why: "out of quota", until: InstantSchema.parse(untilMs) };
  };
}

function failIntegrationsOf(app: TestApplication, failing: StreamId): void {
  app.world.onIntegrate = (stream) => {
    if (stream === failing) throw new Error("The remote did not answer.");
    return undefined;
  };
}

describe("as many streams behind the first of the line as the policy has places", () => {
  it("leave a further request to start, to run its gates and to go on to the forge", async () => {
    const checks = new ChecksAnsweredByHand();
    const app = testApplication({ project, checks, policy: policyWithPlaces(2) });
    const waiting = [second, third];
    const work = await workUntilForgeAskedAboutEach(app, checks, [first, ...waiting]);
    app.world.memory.repository.land("notes.txt", "from elsewhere\n");
    for (const question of [0, 1, 2]) checks.answerQuestion(question);
    await checks.untilAsked(4);
    await plan(app, further, oneStep);
    await work.lookAgain();
    expect((await statusOf(app, further)).status).toBe("running");

    await work.endRunOf(further);
    await checks.untilAsked(5);
    expect((await statusOf(app, further)).status).toBe("checking");
    expect(await statusesOf(app, waiting)).toEqual(["integrating", "integrating"]);

    checks.passAllFromNowOn();
    await work.working;
    expect(entriesInOrder(app)).toEqual([first, second, third, further]);
  });

  it("leave the next wake at the instant when the hold of a further request ends, and it starts then", async () => {
    const clock = handClock();
    const app = testApplication({ clock, policy: policyWithPlaces(2) });
    const holdEndsAt = clock.now() + HOLD_MS;
    postponeRunsOnceOf(app, further, holdEndsAt);
    failIntegrationsOf(app, first);
    for (const id of [first, second, third, further]) await plan(app, id, oneStep);
    await runUntilIdle(app);
    expect(await statusesOf(app, [first, second, third])).toEqual(Array(3).fill("integrating"));
    expect(await statusOf(app, further)).toMatchObject({ status: "ready", hold: { until: holdEndsAt } });
    expect(await nextWake(app)).toBe(holdEndsAt);

    clock.advance(HOLD_MS);
    expect(await nextWake(app)).toBe(clock.now());
    await runUntilIdle(app);
    expect((await statusOf(app, further)).status).toBe("integrating");
    expect(await nextWake(app)).toBe(clock.now() - HOLD_MS + PAUSE_MS);
  });
});

describe("a stream that waits behind the first with its gates to run", () => {
  it("does not wake the work for a disk that is short, since it waits for its turn and not for room", async () => {
    const clock = handClock();
    const app = testApplication({ clock, policy: policyWithPlaces(2) });
    const { world } = app;
    const gatesEnded = Promise.withResolvers<void>();
    const runRound = world.runRound.bind(world);
    world.runRound = async (request) => {
      if (world.memory.repository.trunk !== trunkAtTheStart) await gatesEnded.promise;
      return runRound(request);
    };
    const trunkAtTheStart = world.trunk;
    world.onRun = () => DONE;
    await plan(app, second, oneStep);
    const { asked, raise } = handNews();
    const working = runUntilIdle(app, asked);
    world.onIntegrate = () => {
      if (world.trunk === trunkAtTheStart) world.memory.repository.land("notes.txt", "from elsewhere\n");
      return undefined;
    };
    await until(async () => (await statusOf(app, second)).status === "reverifying");
    await tell(app, second, { type: "CancelStream" });
    raise();
    world.runRound = runRound;
    gatesEnded.resolve();
    await working;
    const rounds = world.rounds.length;

    failIntegrationsOf(app, first);
    await plan(app, first, oneStep);
    await runUntilIdle(app);
    clock.advance(1);
    await tell(app, second, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect(await statusOf(app, second)).toMatchObject({ status: "reverifying", awaits: "gates" });
    expect(world.rounds).toHaveLength(rounds + 1);
    expect(await nextWake(app, undefined, SHORT_DISK)).toBe(clock.now() - 1 + PAUSE_MS);
  });
});

describe("the only place, held by the stream whose integration is under way", () => {
  it("is found taken by the start and by the next wake alike, though a stream created before it became ready at the same instant", async () => {
    const clock = handClock();
    const checks = new ChecksAnsweredByHand();
    const app = testApplication({ project, checks, clock, policy: policyWithPlaces(1) });
    const { world } = app;
    postponeRunsOnceOf(app, further, clock.now() + HOLD_MS);
    const integrationEnds = Promise.withResolvers<void>();
    const ordered: StreamId[] = [];
    const integrate = world.integrate.bind(world);
    world.integrate = async (ofProject, stream, verified) => {
      ordered.push(stream);
      if (stream === second) await integrationEnds.promise;
      return integrate(ofProject, stream, verified);
    };
    for (const id of [first, second]) await plan(app, id, oneStep);
    const timers = handWakeTimers(clock);
    const { asked, raise } = handNews();
    const working = runUntilIdle(app, asked, undefined, timers.startWakeTimer);
    await checks.untilAsked(2);
    world.memory.repository.land("notes.txt", "from elsewhere\n");
    checks.answerQuestion(0);
    await checks.untilAsked(3);
    await tell(app, first, { type: "CancelStream" });
    checks.answerQuestion(2, REFUSED_FOR_CERTAIN);
    await plan(app, further, oneStep);
    raise();
    await until(async () => "hold" in (await statusOf(app, further)));
    await letWorkSettle();
    checks.answerQuestion(1);
    await until(() => ordered.at(-1) === second);
    await tell(app, first, { type: "ResumeStream" });
    clock.advance(HOLD_MS);
    raise();
    await letWorkSettle();

    expect(await statusOf(app, first)).toMatchObject({ status: "reverifying", awaits: "checks" });
    expect((await statusOf(app, second)).status).toBe("integrating");
    expect((await statusOf(app, further)).status).toBe("ready");
    expect(checks.judged).toHaveLength(3);
    expect(timers.startedForMs).not.toContain(0);

    checks.passAllFromNowOn();
    integrationEnds.resolve();
    await working;
    expect(entriesInOrder(app)).toEqual([second, first, further]);
  });
});
