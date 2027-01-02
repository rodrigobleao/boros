import type { StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handleCommand, systemCommandMeta } from "../../log/handle-command.ts";
import { dispatch } from "../../service/dispatch.ts";
import { keepByHand, readKnown } from "../../testing/batches-kept.ts";
import { REMOTE_REFUSES, reportBothRoundsNext } from "../../testing/both-rounds-by-hand.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import {
  cancel,
  expectToHaveEnteredTogether,
  isBatchPassed,
  isTransactionOfPassedBatch,
  letBatchEnter,
  listStreamsThatBegan,
  readEntriesInLog,
  workAndActOnceAfterTransaction,
} from "../../testing/entering-batch.ts";
import { PROJECT_WITH_ENTRY_GATE } from "../../testing/entry-gates.ts";
import { first, kindsInLogOf, second, third } from "../../testing/entry-line.ts";
import { directoryOf, TEST_PROJECT, type TestApplication } from "../../testing/fakes.ts";
import { fourth, PROJECT_WITH_UNHELD_GATE_ALONE } from "../../testing/judged-batch.ts";
import { keepTrunkFromBeingRead, readStanding, THREE } from "../../testing/put-in-batch.ts";
import { historyOf, statusOf } from "../../testing/requests.ts";

const PAIR: readonly StreamId[] = [first, second];

async function readLastBodies(app: TestApplication, stream: StreamId, type: string) {
  return (await historyOf(app, stream)).map(({ body }) => body).filter((body) => body.type === type);
}

async function findWorkOf(app: TestApplication, stream: StreamId) {
  const pending = await app.store.transaction((tx) => tx.pendingEffects());
  const found = pending.find((each) => each.stream === stream);
  if (!found) throw new Error(`Nothing waits for the stream ${stream}.`);
  return found;
}

function haveRemoteAskedAgainAfterDoubt(app: TestApplication, stream: StreamId): Promise<void> {
  return app.store.transaction(async (tx) => {
    for (const { id, origin, effect, ...pending } of await tx.pendingEffects()) {
      if (pending.stream !== stream || effect.kind !== "AwaitChecks") continue;
      const report = { type: "ReportGates", ask: effect.ask, outcome: REMOTE_REFUSES } as const;
      await tx.completeEffect(id);
      await handleCommand(app, tx, systemCommandMeta(app, origin), stream, report);
    }
  });
}

describe("the streams of a batch that passed", () => {
  it.each([
    { where: "with checks at the remote and an unheld gate", project: PROJECT_WITH_ENTRY_GATE },
    { where: "with checks at the remote", project: PROJECT_CHECKED_ONCE_WHOLE },
    { where: "with an unheld gate", project: PROJECT_WITH_UNHELD_GATE_ALONE },
    { where: "with neither", project: TEST_PROJECT },
  ])(
    "enter with one move of the trunk, each with its own commit, in the order of the line, $where",
    async ({ project }) => {
      const shop = await letBatchEnter(THREE, { project, urgent: third });
      const { app, checks, heads } = shop;
      await shop.goOn();

      const inOrder = [first, third, second];
      await expectToHaveEnteredTogether(shop, inOrder);
      expect(new Set(heads.values()).size).toBe(THREE.length);
      const isTrunkRead = project.checks !== undefined;
      expect(checks.trunksRead).toEqual(isTrunkRead ? THREE.map(() => heads.get(second)) : []);
      expect(await readStanding(app)).toMatchObject({ stage: "entering", standing: inOrder });
      expect(await app.store.transaction((tx) => tx.pendingEffects())).toEqual([]);
    },
  );

  it("are answered as passed, whatever each still waits for, with the commit that was judged", async () => {
    const shop = await letBatchEnter(THREE, { areUnheldGatesAway: true });
    const { app, heads } = shop;
    expect((await statusOf(app, first)).status).toBe("proving");
    await shop.goOn();

    await expectToHaveEnteredTogether(shop, THREE);
    const commit = heads.get(third);
    expect((await readLastBodies(app, first, "GatesPassed")).at(-1)).toEqual({
      type: "GatesPassed",
      purpose: "entry",
      commit,
      gates: ["sandbox"],
    });
    expect((await readLastBodies(app, second, "GatesPassed")).at(-1)).toEqual({
      type: "GatesPassed",
      purpose: "integration",
      commit,
      remote: true,
      gates: ["tests"],
    });
  });

  it("are answered for both rounds at once, each as its own, when one of them waits for both, for the remote since a doubt", async () => {
    const shop = await letBatchEnter(THREE);
    const { app, heads } = shop;
    const runRound = app.world.runRound.bind(app.world);
    app.world.runRound = async (request, isGivenUp) => {
      const ending = await runRound(request, isGivenUp);
      if (request.workspace.stream === second && (await reportBothRoundsNext(app, request)))
        await haveRemoteAskedAgainAfterDoubt(app, second);
      return ending;
    };
    await shop.goOn();
    await expectToHaveEnteredTogether(shop, THREE);
    expect(await kindsInLogOf(app, second)).toContain("EntryGatesAwaited");
    const ofBatch = { type: "GatesPassed", commit: heads.get(third) };
    expect((await readLastBodies(app, second, "GatesPassed")).slice(-2)).toEqual([
      { ...ofBatch, purpose: "entry", gates: ["sandbox"] },
      { ...ofBatch, purpose: "integration", remote: true, gates: ["tests"] },
    ]);
    expect(shop.judgements).toEqual([
      { asked: "remote", holds: THREE },
      { asked: "unheld gates", holds: THREE },
    ]);
  });

  it("are told of no check at the remote when the project left it while the batch waited", async () => {
    const shop = await letBatchEnter(THREE, { project: PROJECT_CHECKED_ONCE_WHOLE });
    const readTrunkAgain = keepTrunkFromBeingRead(shop.app);
    await shop.goOn();
    readTrunkAgain();
    await shop.goOn({ ...shop.app, projects: directoryOf(TEST_PROJECT) });
    await expectToHaveEnteredTogether(shop, THREE);
    expect((await readLastBodies(shop.app, second, "GatesPassed")).at(-1)).toEqual({
      type: "GatesPassed",
      purpose: "integration",
      commit: shop.heads.get(third),
      gates: ["tests"],
    });
  });

  it("let the next batch have one more than entered, once the last of them is merged", async () => {
    const shop = await letBatchEnter([first, second, third, fourth]);
    const { app } = shop;
    const mayHave: (number | undefined)[] = [];
    const begun: StreamId[][] = [];
    shop.beforeTrunkMoves = async () => begun.push((await listStreamsThatBegan(app)).toSorted());
    const integrate = app.world.integrate.bind(app.world);
    app.world.integrate = async (...order) => {
      mayHave.push((await readKnown(app))?.nextMayHave);
      return integrate(...order);
    };
    await keepByHand(app, { nextMayHave: 2 });
    await shop.goOn();
    const inLog = (await readEntriesInLog(app)).map(({ stream, enteredWith }) => [stream, enteredWith]);
    expect(inLog).toEqual([
      [first, [second]],
      [second, [first]],
      [third, [fourth]],
      [fourth, [third]],
    ]);
    expect(mayHave).toEqual([2, 2, 3, 3]);
    expect(begun).toEqual([PAIR, [third, fourth]]);
  });
});

describe("a batch before its streams begin to enter", () => {
  it.each(THREE)(
    "is undone by a cancel of any of them that comes right before they begin to enter: %s",
    async (stopped) => {
      const others = THREE.filter((stream) => stream !== stopped);
      const moments: boolean[] = [];
      while (moments.at(-1) !== false) {
        const shop = await letBatchEnter(THREE);
        const { app } = shop;
        const isMoment = isTransactionOfPassedBatch(app, moments.length + 1);
        const { hasActed } = await workAndActOnceAfterTransaction(shop, isMoment, async () => {
          expect((await cancel(app, stopped)).kind).toBe("accepted");
        });
        moments.push(hasActed);
        if (!hasActed) continue;
        expect((await statusOf(app, stopped)).status).toBe("parked");
        expect(app.world.memory.trunkFile(`src/${stopped}.ts`)).toBeUndefined();
        const entries = await readEntriesInLog(app);
        expect(entries.map(({ stream }) => stream).toSorted()).toEqual(others);
        expect(entries.map(({ enteredWith }) => enteredWith?.length)).toEqual([1, 1]);
        for (const id of others) expect(await kindsInLogOf(app, id)).not.toContain("GatesFailed");
      }
      expect(moments.length).toBeGreaterThan(3);
    },
  );

  it("leaves one that is then alone a round of its own, since nothing judged its files", async () => {
    const shop = await letBatchEnter(PAIR, { project: PROJECT_CHECKED_ONCE_WHOLE });
    const { app, judgements } = shop;
    app.world.memory.repository.land("notes.txt", "from elsewhere\n");
    const isAnswered = async () =>
      (await isBatchPassed(app)) && (await statusOf(app, first)).status === "integrating";
    const { hasActed } = await workAndActOnceAfterTransaction(shop, isAnswered, () => cancel(app, second));
    expect(hasActed).toBe(true);
    expect(judgements).toEqual([
      { asked: "remote", holds: PAIR },
      { asked: "remote", holds: [first] },
    ]);
    expect((await kindsInLogOf(app, first)).slice(-4, -1)).toEqual([
      "OwedRoundAwaited",
      "GatesPassed",
      "StreamMerged",
    ]);
  });
});

describe("a batch whose streams began to enter", () => {
  it("holds every one of them to it: a cancel is too late, before the trunk moves and after", async () => {
    const shop = await letBatchEnter(THREE);
    const { app } = shop;
    const refusals: unknown[] = [];
    const cancelThoseLeft = async (left: readonly StreamId[]) => {
      for (const stream of left) refusals.push(await cancel(app, stream));
    };
    shop.beforeTrunkMoves = () => cancelThoseLeft(THREE);
    const integrate = app.world.integrate.bind(app.world);
    app.world.integrate = async (...order) => {
      await cancelThoseLeft(THREE.slice(THREE.indexOf(order[1])));
      return integrate(...order);
    };
    await shop.goOn();
    const tooLate = { kind: "rejected", rejection: { reason: "too_late", status: "integrating" } };
    expect(refusals).toEqual(Array.from({ length: 3 + 3 + 2 + 1 }, () => tooLate));
    await expectToHaveEnteredTogether(shop, THREE);
  });

  it("keeps the last as one that began, when the first began to enter before the turn of the last was settled", async () => {
    const shop = await letBatchEnter(PAIR, { project: TEST_PROJECT });
    const { app } = shop;
    const { moveTrunkToLastOfBatch } = app.world;
    app.world.moveTrunkToLastOfBatch = async () => {
      throw new Error("The remote did not answer.");
    };
    const isPassed = () => isBatchPassed(app);
    await workAndActOnceAfterTransaction(shop, isPassed, async () =>
      dispatch(app, await findWorkOf(app, first)),
    );
    expect((await readStanding(app)).stage).toBe("entering");
    expect((await cancel(app, second)).kind).toBe("rejected");
    Object.assign(app.world, { moveTrunkToLastOfBatch });
    await shop.goOn();
    await expectToHaveEnteredTogether(shop, PAIR);
  });
});
