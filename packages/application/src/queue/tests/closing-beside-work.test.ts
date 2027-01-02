import { InstantSchema, MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it, vi } from "vitest";
import type { IsWaitGivenUp } from "../../agent/closing.ts";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { listTroubles, startBorosThatCloses, waitForEver } from "../../testing/closing-boros.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import { letWorkSettle, until } from "../../testing/requests.ts";
import { ABORTED, readStopsOf, stopQueue } from "../../testing/stopped-queues.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";

const PACE_MS = 10 * MS_PER_MINUTE;
const ORDERS_THAT_CLEAR_THE_START = 2;

function boroWithTroubles() {
  const clock = handClock();
  const troubles = new RecordedTroubles();
  return { clock, troubles, app: testApplication({ clock, troubles }) };
}

const waitForRound = (app: TestApplication) => {
  app.world.onGates = waitForEver;
  return () => app.world.rounds.length === 1;
};

const waitForEvidence = (app: TestApplication) => {
  const askedWith: (IsWaitGivenUp | undefined)[] = [];
  app.world.onGate = () => ABORTED;
  app.world.evidenceOfFailedGate = (_request, isGivenUp?: IsWaitGivenUp) => {
    askedWith.push(isGivenUp);
    return waitForEver();
  };
  return async () => askedWith.length === 1 && (await askedWith[0]?.()) === false;
};

describe("a boros that closes beside a stopped queue", () => {
  it.each([
    ["a round of the rehearsal", waitForRound],
    ["the evidence of a gate of the rehearsal", waitForEvidence],
  ])("gives up the wait for %s, leaves it all as it is, and the next one rehearses", async (_, wait) => {
    const { app, clock, troubles } = boroWithTroubles();
    const { onGates, onGate } = app.world;
    const { evidenceOfFailedGate } = app.world;
    const isWaitedFor = wait(app);
    const forgetRound = vi.spyOn(app.world, "forgetRound");
    await stopQueue(app);
    clock.advance(PACE_MS);
    const before = await readStopsOf(app);
    const { beginToClose } = startBorosThatCloses(app);
    await until(isWaitedFor);

    await beginToClose();

    expect(await readStopsOf(app)).toEqual(before);
    expect(forgetRound).toHaveBeenCalledTimes(ORDERS_THAT_CLEAR_THE_START);
    const tellings = [...troubles.told, ...troubles.ofQueues];
    expect(tellings.filter(({ about }) => about.includes("rehearsal"))).toEqual([]);
    expect(listTroubles(troubles).filter(({ about }) => about === "the work")).toEqual([]);

    Object.assign(app.world, { onGates, onGate, evidenceOfFailedGate });
    await runUntilIdle(app);
    expect(app.rehearsalTurns.asks).toBe(2);
    expect(await readStopsOf(app)).toMatchObject([{ ended: { resumed: [] } }]);
  });

  it("lets the candidate of a rehearsal be made to its end, and starts no round for it", async () => {
    const { app, clock } = boroWithTroubles();
    const made = Promise.withResolvers<void>();
    const { candidate } = app.workspaces;
    const makeCandidate = vi.fn<typeof candidate>(async (...asked) => {
      await made.promise;
      return candidate.apply(app.workspaces, asked);
    });
    app.workspaces.candidate = makeCandidate;
    await stopQueue(app);
    clock.advance(PACE_MS);
    const { hasEnded, beginToClose } = startBorosThatCloses(app);
    await until(() => makeCandidate.mock.calls.length === 1);

    const closed = beginToClose();
    await letWorkSettle();
    expect(hasEnded()).toBe(false);
    made.resolve();
    await closed;

    expect(app.world.rounds).toEqual([]);
  });

  it("lets a notice of the stop end, and keeps that its owner was told", async () => {
    const { app, clock } = boroWithTroubles();
    const taken = Promise.withResolvers<void>();
    const asked: string[] = [];
    app.world.onNoticeOfQueueStop = ({ kind }) => {
      asked.push(kind);
      return taken.promise;
    };
    await stopQueue(app, undefined, { since: InstantSchema.parse(clock.now()), ownerToldAt: undefined });
    const { hasEnded, beginToClose } = startBorosThatCloses(app);
    await until(() => asked.length === 1);

    const closing = beginToClose();
    await letWorkSettle();
    expect(hasEnded()).toBe(false);
    taken.resolve();
    await closing;

    expect(await readStopsOf(app)).toMatchObject([{ ownerToldAt: clock.now() }]);
  });
});
