import { describe, expect, it } from "vitest";
import { readKnown } from "../testing/batches-kept.ts";
import {
  ahead,
  listEntered,
  listOrderOfEntry,
  nameStreams,
  openShopBehindOne,
} from "../testing/entries-watched.ts";
import { kindsInLogOf } from "../testing/entry-line.ts";
import { TEST_POLICY, type TestApplication } from "../testing/fakes.ts";
import { historyOf } from "../testing/requests.ts";

const THREE = nameStreams(3);
const [, second] = THREE;

async function enterWith(policyOf: (app: TestApplication) => TestApplication["policy"]) {
  const { app, watched, goOn } = await openShopBehindOne(THREE, 1);
  const { store } = app;
  const kept: unknown[] = [];
  const transaction: TestApplication["store"]["transaction"] = (work) =>
    store.transaction((tx) =>
      work({
        ...tx,
        keepKnownOfEntryBatch: (...given) => {
          kept.push(given);
          return tx.keepKnownOfEntryBatch(...given);
        },
      }),
    );
  await goOn({ ...app, policy: policyOf(app), store: { transaction, close: () => store.close() } });
  const logs = await Promise.all([ahead, ...THREE].map((stream) => historyOf(app, stream)));
  return { app, watched, kept, logs };
}

describe("a policy that lets one stream enter at a time", () => {
  it("keeps no record of a batch, and each enters with a round and a move of its own", async () => {
    const { app, watched, kept } = await enterWith(({ policy }) => policy);
    expect(kept).toEqual([]);
    expect(await readKnown(app)).toBeUndefined();
    expect(listEntered(watched)).toEqual([ahead, ...THREE].map((stream) => [stream]));
    expect(await listOrderOfEntry(app)).toEqual([ahead, ...THREE]);
    expect(watched.rounds.filter(({ holds }) => !holds.includes(ahead))).toEqual(
      THREE.flatMap((stream) => [
        { asked: "remote", holds: [stream] },
        { asked: "sandbox", holds: [stream] },
      ]),
    );
  });

  it("writes the events of a policy that leaves the number out, each as it was before there was one", async () => {
    const said = await enterWith(({ policy }) => policy);
    const leftOut = await enterWith(() => TEST_POLICY);
    expect(said.logs).toEqual(leftOut.logs);
    expect(leftOut.kept).toEqual([]);
    if (second === undefined) throw new Error("There is no second.");
    expect(await kindsInLogOf(leftOut.app, second)).toEqual([
      "StreamPlanned",
      "RunStarted",
      "RunSucceeded",
      "GatesPassed",
      "StepSealed",
      "ChecksAwaited",
      "GatesPassed",
      "ChangeAssessed",
      "StreamRebased",
      "ChecksAwaited",
      "GatesPassed",
      "EntryGatesAwaited",
      "GatesPassed",
      "ChangeRecorded",
      "StreamMerged",
      "TrunkPassed",
    ]);
  });
});
