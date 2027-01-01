import { describe, expect, it } from "vitest";
import {
  type BothRoundsBench,
  holdRunsFromNowOn,
  letStreamEnter,
  workUntilLastGatesAreAsked,
  workUntilRemoteIsAsked,
} from "../testing/both-rounds-by-hand.ts";
import { ROOMY_BYTES } from "../testing/disk.ts";
import { READ_BY_A_REVIEWER } from "../testing/entry-gates.ts";
import { kindsInLogOf } from "../testing/entry-line.ts";
import { letWorkSettle, statusOf, stream, until } from "../testing/requests.ts";
import {
  findUnheldRound,
  listKindsPending,
  makeDeafToStops,
  REFUSALS,
  WORDS_TOLD,
} from "../testing/side-left.ts";

describe("a stream that one side refuses for good while the other goes on", () => {
  it("goes back to an agent once the unheld gates that were left are ended", async () => {
    const work = await workUntilRemoteIsAsked();
    const { app, remote, working } = work;
    const round = await findUnheldRound(app);
    const { listRunsHeld, letRunsGoOn } = holdRunsFromNowOn(app);

    remote.answer(1, REFUSALS.remote);
    await until(() => listRunsHeld().length === 1);
    expect(app.world.stopped).toEqual([round]);
    expect(await app.world.list()).toEqual([{ kind: "run", ref: listRunsHeld()[0]?.run }]);
    expect(await listKindsPending(app)).toEqual(["ExecuteRun"]);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "running",
      attempt: 2,
      feedback: WORDS_TOLD.remote,
    });
    letRunsGoOn();
    await letStreamEnter(work, { remote: 2, lastGates: 2 });
    await working;
    expect(app.world.stopped).toEqual([round]);
  });

  it("goes back to an agent at once when the remote is what is left, and enters with that question unanswered", async () => {
    const work = await workUntilRemoteIsAsked();
    const { app, remote, lastGates, working } = work;
    const { listRunsHeld, letRunsGoOn } = holdRunsFromNowOn(app);

    lastGates.answer(1, REFUSALS.lastGates);
    await until(() => listRunsHeld().length === 1);
    expect(app.world.stopped).toEqual([]);
    expect(await listKindsPending(app)).toEqual(["ExecuteRun"]);
    expect(await statusOf(app, stream)).toMatchObject({ attempt: 2, feedback: WORDS_TOLD.lastGates });

    letRunsGoOn();
    await letStreamEnter(work, { remote: 2, lastGates: 2 });
    remote.answer(1);
    await working;
  });

  it("starts no run before the unheld gates that were told to stop have ended", async () => {
    const { app, remote, lastGates, lookAgain } = await workUntilRemoteIsAsked();
    const told = makeDeafToStops(app);
    const { listRunsHeld } = holdRunsFromNowOn(app);
    remote.answer(1, REFUSALS.remote);
    await until(() => told.length === 1);
    await lookAgain();
    expect(await listKindsPending(app)).toEqual(["ExecuteRun"]);
    expect(listRunsHeld()).toEqual([]);

    lastGates.answer(1);
    await until(() => listRunsHeld().length === 1);
  });

  it("starts no run before everything that the unheld gates started has been told to stop", async () => {
    const { app, remote, lookAgain } = await workUntilRemoteIsAsked();
    const ended = Promise.withResolvers<void>();
    const stop = app.world.stop.bind(app.world);
    app.world.stop = async (work) => {
      await stop(work);
      await ended.promise;
    };
    const { listRunsHeld } = holdRunsFromNowOn(app);
    remote.answer(1, REFUSALS.remote);
    await until(() => app.world.stopped.length === 1);
    await lookAgain();
    expect(listRunsHeld()).toEqual([]);

    ended.resolve();
    await until(() => listRunsHeld().length === 1);
  });

  it("starts no run while the wait that was dropped still offers its commit to the remote, which is then not asked", async () => {
    const offered = Promise.withResolvers<void>();
    const holdOffer = ({ app: { world } }: BothRoundsBench) => {
      const offer = world.offer;
      world.offer = async (...commit) => {
        world.offer = offer;
        await offered.promise;
        await offer(...commit);
      };
    };
    const { app, remote, lastGates, working, lookAgain } = await workUntilLastGatesAreAsked({
      whenBothAreNext: holdOffer,
    });
    const { listRunsHeld, letRunsGoOn } = holdRunsFromNowOn(app);
    lastGates.answer(1, REFUSALS.lastGates);
    await letWorkSettle();
    await lookAgain();
    expect(await listKindsPending(app)).toEqual(["ExecuteRun"]);
    expect(listRunsHeld()).toEqual([]);

    offered.resolve();
    await until(() => listRunsHeld().length === 1);
    expect(remote.askedAbout).toEqual([]);
    letRunsGoOn();
    await letStreamEnter({ app, remote, lastGates }, { remote: 1, lastGates: 2 });
    await working;
  });

  it("goes back to an agent at once when the unheld side finds that the trunk took the same lines", async () => {
    const work = await workUntilRemoteIsAsked({
      policy: { ...READ_BY_A_REVIEWER, disk: { floorGigabytes: 1 } },
      whenBothAreNext: ({ disk }) => {
        disk.free = 0;
      },
    });
    const { app, disk, remote, lastGates, lookAgain, working } = work;
    const { listRunsHeld, letRunsGoOn } = holdRunsFromNowOn(app);
    app.world.memory.repository.land("src/stream-1.ts", "from elsewhere\n");
    disk.free = ROOMY_BYTES;
    await lookAgain();
    expect(listRunsHeld()).toHaveLength(1);
    expect(await listKindsPending(app)).toEqual(["ExecuteRun"]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "running", feedback: { kind: "conflict" } });
    expect(lastGates.askedAbout).toEqual([]);

    remote.answer(1, REFUSALS.remote);
    await letWorkSettle();
    expect(await kindsInLogOf(app, stream)).not.toContain("GatesFailed");
    letRunsGoOn();
    await letStreamEnter(work, { remote: 2, lastGates: 1 });
    await working;
  });
});
