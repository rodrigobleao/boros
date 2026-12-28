import { MICRO_USD_PER_USD, MS_PER_MINUTE, PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { RoundCutShort } from "../../gates/gate-runner.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { failToReachRemote } from "../../testing/beside-lasting-run.ts";
import { handClock } from "../../testing/clocks.ts";
import {
  directoryOf,
  TEST_POLICY,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { leftByRehearsalsIn, REHEARSED } from "../../testing/rehearsals.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell, twoSteps } from "../../testing/requests.ts";
import {
  ABORTED,
  abortGatesOf,
  CAUSE_ABORTED,
  endStopOfQueue,
  ofBlog,
  parkByCause,
  planInBlog,
  readStopsOf,
  readWhatIsKeptOf,
  stopQueue,
  stopQueueByCause,
  withBlogBesideShop,
} from "../../testing/stopped-queues.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";

const SPENT_USD = 0.05;
const PACE_MS = 10 * MS_PER_MINUTE;
const NO_REVISITS = PolicySchema.parse({ ...TEST_POLICY, revisit: { times: 0 } });
const [other, waiting, third] = ["stream-2", "waiting", "stream-3"].map((id) => StreamIdSchema.parse(id));
if (!other || !waiting || !third) throw new Error("The names of the streams are missing.");

const SUBJECT = "the rehearsal of the project shop";
const TOLD_BEFORE_WHAT_WENT_WRONG =
  "The queue of the project shop was stopped, so its trunk was to be rehearsed. ";

class StoreNotingLogsRead extends MemoryStore {
  readonly logsRead = new Set<StreamId>();

  override transaction: MemoryStore["transaction"] = (work) =>
    super.transaction((tx) =>
      work({
        ...tx,
        eventsOf: (id) => {
          this.logsRead.add(id);
          return tx.eventsOf(id);
        },
      }),
    );
}

function shopWithNoRevisits(project = TEST_PROJECT, store = new MemoryStore()) {
  const clock = handClock();
  const troubles = new RecordedTroubles();
  const app = testApplication({ clock, policy: NO_REVISITS, project, store, troubles });
  const wrongAtLastRehearsal = () => troubles.told.findLast(({ about }) => about === SUBJECT)?.wrong;
  return { app, clock, wrongAtLastRehearsal };
}

async function listWhoResumed(app: TestApplication, id: StreamId) {
  const resumes = (await historyOf(app, id)).filter(({ body }) => body.type === "StreamResumed");
  return resumes.map(({ meta }) => meta.actor.kind);
}

describe("a stopped queue whose trunk passes its rehearsal", () => {
  it("starts sessions again and takes up what the cause had parked, also with no revisit left, and its record names it", async () => {
    const { app, clock, wrongAtLastRehearsal } = shopWithNoRevisits();
    await parkByCause(app, [stream, other]);
    await plan(app, waiting, oneStep);
    abortGatesOf(app, () => false);
    clock.advance(PACE_MS - 1);
    await runUntilIdle(app);
    expect(app.rehearsalTurns.asks).toBe(0);
    expect((await statusOf(app, waiting)).status).toBe("ready");

    clock.advance(1);
    await runUntilIdle(app);
    for (const id of [stream, other, waiting]) expect((await statusOf(app, id)).status).toBe("merged");
    expect(await listWhoResumed(app, stream)).toEqual(["system"]);
    const [stop, ...more] = await readStopsOf(app);
    expect(more).toEqual([]);
    expect(stop).toMatchObject({ ...CAUSE_ABORTED, ended: { at: clock.now(), resumed: [stream, other] } });
    expect(stop?.lastRehearsalNotPassedAt).toBeUndefined();
    expect(app.rehearsalTurns.asks).toBe(1);
    expect(await app.rehearsalTurns.take()).toMatchObject({ status: "taken" });
    expect((await leftByRehearsalsIn(app)).filter((each) => each.includes("rehearsal-"))).toEqual([]);
    expect(wrongAtLastRehearsal()).toEqual([]);
    expect(await nextWake(app)).toBeUndefined();
  });

  it("leaves parked what another cause, another reason or a word of its owner parked, and what is of another project", async () => {
    const { app: alone, clock } = shopWithNoRevisits();
    const app = withBlogBesideShop(alone);
    await planInBlog(app);
    await parkByCause(app, [waiting]);
    await tell(app, waiting, { type: "CancelStream" });
    app.world.onGate = () => ({ ...ABORTED, exitCode: 137 });
    await plan(app, other, oneStep);
    await runUntilIdle(app);
    await parkByCause(app, [third]);
    abortGatesOf(app, () => false);
    app.world.onIntegrate = failToReachRemote;
    await tell(app, third, { type: "ResumeStream" });
    await runPastPauses(app, clock);
    app.world.onIntegrate = () => undefined;
    expect((await historyOf(app, third)).map(({ body }) => body.type)).toContain("GatesCouldNotRun");
    await parkByCause(app, [stream]);
    abortGatesOf(app, () => false);
    expect(await readStopsOf(app)).toEqual([]);
    const left = await readWhatIsKeptOf(app, [other, third, waiting, ofBlog]);
    await stopQueueByCause(app);

    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect((await readStopsOf(app))[0]?.ended?.resumed).toEqual([stream]);
    expect(await readWhatIsKeptOf(app, [other, third, waiting, ofBlog])).toEqual(left);
    const reasons = await Promise.all([other, third, waiting, ofBlog].map((id) => statusOf(app, id)));
    expect(reasons.map((state) => ("reason" in state ? state.reason : state.status))).toEqual([
      "could_not_run",
      "effect_failed",
      "cancelled",
      "could_not_run",
    ]);
  });

  it("takes up each stream whose setup could not run, also one that spent the whole budget of the policy, and names both", async () => {
    const { app, clock } = shopWithNoRevisits(REHEARSED);
    app.world.usage = { ...app.world.usage, costMicroUsd: SPENT_USD * MICRO_USD_PER_USD };
    let isBroken = false;
    app.world.onGate = ({ name }) => (isBroken && name === "install" ? ABORTED : { kind: "passed" });
    await plan(app, stream, oneStep);
    isBroken = true;
    await runUntilIdle(app);
    isBroken = false;
    const seal = app.world.seal.bind(app.world);
    app.world.seal = (project, id, label) => {
      isBroken = true;
      return seal(project, id, label);
    };
    await plan(app, other, twoSteps);
    await runUntilIdle(app);
    for (const id of [stream, other]) {
      expect((await historyOf(app, id)).at(-2)?.body.type).toBe("SetupCouldNotRun");
    }
    await stopQueueByCause(app, "stop-1", { ...CAUSE_ABORTED, gate: "install" });

    isBroken = false;
    app.world.seal = seal;
    const poor = {
      ...app,
      policy: PolicySchema.parse({ ...NO_REVISITS, budget: { ...NO_REVISITS.budget, streamUsd: SPENT_USD } }),
    };
    clock.advance(PACE_MS);
    await runUntilIdle(poor);
    expect((await readStopsOf(app))[0]?.ended?.resumed).toEqual([stream, other]);
    for (const id of [stream, other]) expect((await statusOf(app, id)).status).toBe("merged");
  });

  it("goes on in the same way when the project names no setup and no gate any more, and runs no command", async () => {
    const { app, clock, wrongAtLastRehearsal } = shopWithNoRevisits();
    await parkByCause(app, [stream]);
    await stopQueueByCause(app);
    const withoutCommands = ProjectConfigSchema.parse({ ...TEST_PROJECT, gates: [] });
    const rounds = app.world.rounds.length;
    clock.advance(PACE_MS);
    await runUntilIdle({ ...app, projects: directoryOf(withoutCommands) });
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect((await readStopsOf(app))[0]?.ended?.resumed).toEqual([stream]);
    expect(app.world.rounds.slice(rounds).filter(({ gates }) => gates.length > 0)).toEqual([]);
    expect(wrongAtLastRehearsal()).toEqual([]);
  });

  it("leaves the record of a stop that ended meanwhile as it is, and the one of a stop that began since", async () => {
    const { app, clock } = shopWithNoRevisits();
    await stopQueue(app);
    app.world.onGates = async () => {
      await endStopOfQueue(app);
      await stopQueueByCause(app, "stop-that-began-since");
      return { kind: "passed" };
    };
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(app.world.rounds).toHaveLength(1);
    const [ended, standing] = await readStopsOf(app);
    expect(ended?.ended).toMatchObject({ at: 9, resumed: [] });
    expect(standing).toMatchObject({ id: "stop-that-began-since", since: clock.now() });
    expect(standing?.ended).toBeUndefined();
  });

  it("reads the log of no stream that is over to find the ones to take up", async () => {
    const store = new StoreNotingLogsRead();
    const { app, clock } = shopWithNoRevisits(TEST_PROJECT, store);
    await plan(app, other, oneStep);
    await runUntilIdle(app);
    await parkByCause(app, [stream]);
    await stopQueueByCause(app);
    abortGatesOf(app, () => false);
    store.logsRead.clear();
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect([...store.logsRead]).toEqual([stream]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("says what the rehearsal could not take away, and goes on all the same", async () => {
    const { app, clock, wrongAtLastRehearsal } = shopWithNoRevisits();
    await parkByCause(app, [stream]);
    await stopQueueByCause(app);
    abortGatesOf(app, () => false);
    let discards = 0;
    const discard = app.world.discard.bind(app.world);
    app.world.discard = async (project, id) => {
      if (++discards === 2) throw new Error("The folder is busy.");
      return discard(project, id);
    };
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(wrongAtLastRehearsal()).toEqual([
      `${TOLD_BEFORE_WHAT_WENT_WRONG}The setup and the gates of the project passed on its trunk. What the rehearsal made could not all be taken away.`,
    ]);
  });
});

describe("a stopped queue whose trunk does not pass its rehearsal", () => {
  type Shop = ReturnType<typeof shopWithNoRevisits>["app"];
  it.each([
    {
      how: "a command that could not run",
      spoil: (app: Shop) => abortGatesOf(app, () => true),
      words: 'The gate "tests" ran on the trunk and failed: a signal ended it, with exit code 134.',
    },
    {
      how: "a workspace that could not be made ready",
      spoil: (app: Shop) => {
        app.world.prepare = () => Promise.reject(new Error("There is no room."));
      },
      words: "No workspace of the trunk could be made, so nothing was rehearsed.",
    },
    {
      how: "a round that was cut short",
      spoil: (app: Shop) => {
        app.world.onGates = () => Promise.reject(new RoundCutShort("It was ended."));
      },
      words:
        "The rehearsal was cut short before its commands ended, as when a boros that starts ends what no stream waits for. That says nothing of any gate.",
    },
    {
      how: "a turn that could not be asked for",
      spoil: (app: Shop) => {
        app.rehearsalTurns.failing = "The data folder cannot be written.";
      },
      words: "The data folder cannot be written.",
    },
  ])(
    "holds everything, ends no work, says $how and is asked again only when due",
    async ({ spoil, words }) => {
      const { app, clock, wrongAtLastRehearsal } = shopWithNoRevisits();
      await parkByCause(app, [stream]);
      await stopQueueByCause(app);
      await plan(app, waiting, oneStep);
      const kept = await readWhatIsKeptOf(app, [stream, waiting]);
      spoil(app);
      clock.advance(PACE_MS);
      await runUntilIdle(app);
      const endedAt = clock.now();
      expect(app.rehearsalTurns.asks).toBe(1);
      expect(await readStopsOf(app)).toMatchObject([{ id: "stop-1", lastRehearsalNotPassedAt: endedAt }]);
      expect((await readStopsOf(app))[0]?.ended).toBeUndefined();
      expect(wrongAtLastRehearsal()).toEqual([`${TOLD_BEFORE_WHAT_WENT_WRONG}${words}`]);

      clock.advance(PACE_MS - 1);
      const startedAgain = { ...app };
      await runUntilIdle(startedAgain);
      expect(await nextWake(startedAgain)).toBe(endedAt + PACE_MS);
      expect(app.rehearsalTurns.asks).toBe(1);
      clock.advance(1);
      await runUntilIdle(startedAgain);
      expect(app.rehearsalTurns.asks).toBe(2);
      expect(await readWhatIsKeptOf(app, [stream, waiting])).toEqual(kept);
      app.rehearsalTurns.failing = undefined;
      expect(await app.rehearsalTurns.take()).toMatchObject({ status: "taken" });
    },
  );
});
