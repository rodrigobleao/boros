import type { CommitId, StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { keepByHand } from "../../testing/batches-kept.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import {
  describeEntry,
  expectToHaveEnteredTogether,
  letBatchEnter,
  listStreamsThatBegan,
  readEntriesInLog,
} from "../../testing/entering-batch.ts";
import { first, kindsInLogOf, second, third } from "../../testing/entry-line.ts";
import { readStanding, THREE } from "../../testing/put-in-batch.ts";
import { statusOf, tell } from "../../testing/requests.ts";

const TRIES_BEFORE_IT_IS_GIVEN_UP = 3;
const TRIES_LEFT_TO_FIRST = TRIES_BEFORE_IT_IS_GIVEN_UP - 1;

describe("the entry of a batch that is cut short", () => {
  it("is made again, with nobody begun meanwhile, when the trunk moved from outside right before", async () => {
    const shop = await letBatchEnter(THREE, { project: PROJECT_CHECKED_ONCE_WHOLE });
    const { app, judgements } = shop;
    const begun: StreamId[][] = [];
    shop.beforeTrunkMoves = async () => {
      begun.push(await listStreamsThatBegan(app));
      if (begun.length > 1) return;
      app.world.memory.repository.land("notes.txt", "from elsewhere\n");
      const { putOwnCommitsOnTopOf } = app.world;
      app.world.putOwnCommitsOnTopOf = async (...order) => {
        Object.assign(app.world, { putOwnCommitsOnTopOf });
        begun.push(await listStreamsThatBegan(app));
        return putOwnCommitsOnTopOf(...order);
      };
    };
    await shop.goOn();
    const [atFirstMove, whenPutAgain, atSecondMove] = begun;
    expect(atFirstMove).toEqual(expect.arrayContaining(THREE));
    expect(whenPutAgain).toHaveLength(1);
    expect(atSecondMove).toEqual(expect.arrayContaining(THREE));
    expect(judgements).toEqual([
      { asked: "remote", holds: THREE },
      { asked: "remote", holds: THREE },
    ]);
    const inOrder = (await readStanding(app)).standing;
    await expectToHaveEnteredTogether(shop, inOrder);
    expect(app.world.memory.trunkFile("notes.txt")).toBeDefined();
    for (const id of THREE) expect(await kindsInLogOf(app, id)).not.toContain("GatesFailed");
  });

  it("is made again of no more than the record let in before, when the trunk moved from outside", async () => {
    const shop = await letBatchEnter(THREE);
    const { app } = shop;
    await keepByHand(app, { nextMayHave: 2 });
    const standingAtMoves: StreamId[][] = [];
    shop.beforeTrunkMoves = async () => {
      standingAtMoves.push((await readStanding(app)).standing.toSorted());
      if (standingAtMoves.length === 1) app.world.memory.repository.land("notes.txt", "from elsewhere\n");
    };
    await shop.goOn();
    expect(standingAtMoves.slice(0, 2)).toEqual([
      [first, second],
      [first, second],
    ]);
    expect((await statusOf(app, third)).status).toBe("merged");
  });

  it("is made again, and is not said to have moved the trunk, when another put the work of the first there", async () => {
    const shop = await letBatchEnter(THREE);
    const { app } = shop;
    const { memory } = app.world;
    const headOfFirst: CommitId[] = [];
    shop.beforeTrunkMoves = async () => {
      if (headOfFirst.length > 0) return;
      headOfFirst.push(memory.headOf(first));
      memory.repository.trunk = memory.headOf(first);
      memory.repository.land("notes.txt", "from elsewhere\n");
    };
    await shop.goOn();
    const [ofFirst, ...ofOthers] = await readEntriesInLog(app);
    expect(ofFirst).toEqual({ stream: first, commit: headOfFirst[0] });
    expect(ofOthers).toEqual([second, third].map((id) => describeEntry(shop, id, [second, third])));
  });

  it("waits for a remote that fails, and enters once it answers, with nothing more in the logs", async () => {
    const shop = await letBatchEnter(THREE);
    const { app } = shop;
    let failures = TRIES_LEFT_TO_FIRST - 1;
    shop.beforeTrunkMoves = async () => {
      failures -= 1;
      if (failures >= 0) throw new Error("The remote did not answer.");
    };
    await shop.goOn();
    expect(await readEntriesInLog(app)).toEqual([]);
    expect((await listStreamsThatBegan(app)).toSorted()).toEqual(THREE);
    const logs = () => Promise.all(THREE.map((id) => kindsInLogOf(app, id)));
    const before = await logs();
    await shop.goOn();
    await expectToHaveEnteredTogether(shop, THREE);
    expect(await logs()).toEqual(before.map((kinds) => [...kinds, "StreamMerged", "TrunkPassed"]));
  });

  it("is undone when its first is parked by a remote that goes on failing, and the others enter without it", async () => {
    const shop = await letBatchEnter(THREE);
    const { app } = shop;
    let failures = TRIES_LEFT_TO_FIRST;
    shop.beforeTrunkMoves = async () => {
      failures -= 1;
      if (failures >= 0) throw new Error("The remote did not answer.");
    };
    const begunWhenPutAgain: StreamId[][] = [];
    const { putOwnCommitsOnTopOf } = app.world;
    app.world.putOwnCommitsOnTopOf = async (...order) => {
      if (failures === 0) begunWhenPutAgain.push(await listStreamsThatBegan(app));
      return putOwnCommitsOnTopOf(...order);
    };
    for (let tried = 0; tried < TRIES_LEFT_TO_FIRST; tried += 1) await shop.goOn();
    expect(await statusOf(app, first)).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(begunWhenPutAgain[0]).toEqual([second]);
    await expectToHaveEnteredTogether(shop, (await readStanding(app)).standing);
    expect((await readEntriesInLog(app)).map(({ stream }) => stream).toSorted()).toEqual([second, third]);
    expect(app.world.memory.trunkFile(`src/${first}.ts`)).toBeUndefined();

    await tell(app, first, { type: "ResumeStream" });
    await shop.goOn();
    expect((await statusOf(app, first)).status).toBe("merged");
    expect(app.world.memory.trunkFile(`src/${first}.ts`)).toBeDefined();
  });

  it("leaves the others in the trunk, which moved once, when its first is parked after the move", async () => {
    const shop = await letBatchEnter(THREE);
    const { app } = shop;
    const integrate = app.world.integrate.bind(app.world);
    app.world.integrate = async (...order) => {
      if (order[1] === first) throw new Error("The folder is in use.");
      return integrate(...order);
    };
    for (let tried = 0; tried < TRIES_LEFT_TO_FIRST; tried += 1) await shop.goOn();
    expect(await statusOf(app, first)).toMatchObject({ status: "parked", reason: "effect_failed" });
    const ofOthers = [second, third].map((stream) => ({ stream, commit: shop.heads.get(stream) }));
    expect(await readEntriesInLog(app)).toEqual(ofOthers);

    Object.assign(app.world, { integrate });
    await tell(app, first, { type: "ResumeStream" });
    await shop.goOn();
    expect(await statusOf(app, first)).toMatchObject({ status: "merged", commit: shop.heads.get(first) });
    expect(shop.trunkWentTo).toEqual([shop.heads.get(third)]);
    expect(app.world.trunk).toBe(shop.heads.get(third));
  });

  it("goes on with the next when one of them is parked after the trunk moved, and that one is found in the trunk later", async () => {
    const shop = await letBatchEnter(THREE);
    const { app } = shop;
    const integrate = app.world.integrate.bind(app.world);
    app.world.integrate = async (...order) => {
      if (order[1] === second) throw new Error("The folder is in use.");
      return integrate(...order);
    };
    for (let tried = 0; tried < TRIES_BEFORE_IT_IS_GIVEN_UP; tried += 1) await shop.goOn();
    expect(await statusOf(app, second)).toMatchObject({ status: "parked", reason: "effect_failed" });
    const entered = [first, third].map((stream) => describeEntry(shop, stream, THREE));
    expect(await readEntriesInLog(app)).toEqual(entered);

    Object.assign(app.world, { integrate });
    const { trunk } = app.world;
    await tell(app, second, { type: "ResumeStream" });
    await shop.goOn();
    expect(await statusOf(app, second)).toMatchObject({ status: "merged", commit: shop.heads.get(second) });
    expect(app.world.trunk).toBe(trunk);
  });

  it("is made again of those left when its work was forced out of the trunk, and carries none of that there", async () => {
    const shop = await letBatchEnter(THREE);
    const { app } = shop;
    const trunkBefore = app.world.trunk;
    const integrate = app.world.integrate.bind(app.world);
    const merged: StreamId[] = [];
    app.world.integrate = async (...order) => {
      merged.push(order[1]);
      const answer = await integrate(...order);
      if (merged.length === 1) app.world.memory.repository.trunk = trunkBefore;
      return answer;
    };
    const { putOwnCommitsOnTopOf } = app.world;
    const lookedFor: unknown[] = [];
    const headsOfFirstEntry: (CommitId | undefined)[] = [];
    app.world.putOwnCommitsOnTopOf = async (...order) => {
      const answer = await putOwnCommitsOnTopOf(...order);
      if (merged.length === 1 && lookedFor.length === 0) {
        lookedFor.push(...order.slice(1), answer);
        headsOfFirstEntry.push(...THREE.map((id) => shop.heads.get(id)));
      }
      return answer;
    };
    await shop.goOn();
    const [ofFirst, ...ofOthers] = await readEntriesInLog(app);
    expect(ofFirst).toMatchObject({ stream: first, enteredWith: [second, third] });
    expect(ofOthers).toEqual([second, third].map((id) => describeEntry(shop, id, [second, third])));
    expect(app.world.memory.trunkFile(`src/${first}.ts`)).toBeUndefined();
    expect(shop.judgements).toContainEqual({ asked: "remote", holds: [second, third] });
    expect(merged).toEqual(THREE);
    const [headOfFirst, headOfSecond] = headsOfFirstEntry;
    const whereItStands = { kind: "commit", commit: headOfFirst };
    expect(lookedFor).toEqual([second, headOfSecond, whereItStands, { kind: "on_top" }]);
  });

  it("is made again of all when its work was forced out right before the first is merged, which moves no trunk", async () => {
    const shop = await letBatchEnter(THREE);
    const { app } = shop;
    const { memory } = app.world;
    memory.repository.land("notes.txt", "from elsewhere\n");
    const trunkBefore = app.world.trunk;
    const integrate = app.world.integrate.bind(app.world);
    const answers: unknown[] = [];
    app.world.integrate = async (...order) => {
      if (answers.length === 0) memory.repository.trunk = trunkBefore;
      const answer = await integrate(...order);
      answers.push(answer);
      return answer;
    };
    await shop.goOn();
    expect(answers[0]).toEqual({ kind: "round_owed" });
    expect(shop.trunkWentTo).toHaveLength(2);
    const entries = await readEntriesInLog(app);
    const inOrder = entries.map(({ stream }) => stream);
    expect(inOrder.toSorted()).toEqual(THREE);
    expect(entries).toEqual(inOrder.map((id) => describeEntry(shop, id, inOrder)));
    expect(app.world.trunk).toBe(shop.trunkWentTo[1]);
  });
});
