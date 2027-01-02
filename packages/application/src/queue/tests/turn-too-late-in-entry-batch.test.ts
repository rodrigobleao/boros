import type { StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { keepStanding } from "../../testing/batches-kept.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { cancel, readEntriesInLog } from "../../testing/entering-batch.ts";
import { first, second } from "../../testing/entry-line.ts";
import type { TestApplication } from "../../testing/fakes.ts";
import { letBatchBeJudged } from "../../testing/judged-batch.ts";
import { leaveStreamsInLine, readStanding } from "../../testing/put-in-batch.ts";
import { TURN_ENDED } from "../judge-last-of-batch.ts";
import { goOnInEntryBatch, type TurnInEntryBatch, takeTurnInEntryBatch } from "../put-in-entry-batch.ts";

const PAIR: readonly StreamId[] = [first, second];
const ENTERS_WITH_OTHERS: TurnInEntryBatch = { kind: "enters_with_others" };

async function findWorkNotBegun({ store }: TestApplication, stream: StreamId) {
  return store.transaction(async (tx) => {
    const findWork = async () => (await tx.pendingEffects()).find((each) => each.stream === stream);
    const begun = await findWork();
    if (begun) await tx.postponeEffect(begun.id);
    const found = await findWork();
    if (!found) throw new Error(`Nothing waits for the stream ${stream}.`);
    return found;
  });
}

async function cancelBoth(app: TestApplication): Promise<void> {
  for (const stream of PAIR) expect((await cancel(app, stream)).kind).toBe("accepted");
}

async function takeUpTurn(app: TestApplication, stream: StreamId, turn: TurnInEntryBatch) {
  const pending = await findWorkNotBegun(app, stream);
  const goOnAsToday = () => Promise.reject(new Error("It went on alone."));
  return () => goOnInEntryBatch(app, PROJECT_CHECKED_ONCE_WHOLE, { pending, turn }, goOnAsToday);
}

describe("a turn in a batch that is carried out once the line is another", () => {
  it("lets nothing enter when the line is empty by then", async () => {
    const { app } = await leaveStreamsInLine({ streams: PAIR });
    await keepStanding(app, PAIR, { stage: "passed" });
    const goOn = await takeUpTurn(app, first, ENTERS_WITH_OTHERS);
    await cancelBoth(app);
    expect(await goOn()).toEqual(TURN_ENDED);
    expect(await readEntriesInLog(app)).toEqual([]);
  });

  it("lets nothing enter, and leaves the batch as it passed, when another is the first in the line", async () => {
    const { app, putWhole } = await leaveStreamsInLine({ streams: PAIR });
    await keepStanding(app, PAIR, { stage: "passed" });
    const goOn = await takeUpTurn(app, second, ENTERS_WITH_OTHERS);
    expect(await goOn()).toEqual(TURN_ENDED);
    expect(putWhole).toEqual([]);
    expect(await readStanding(app)).toMatchObject({ stage: "passed", standing: PAIR });
  });

  it("lets the one enter that stands alone in the batch by then", async () => {
    const { app } = await leaveStreamsInLine({ streams: [first] });
    await keepStanding(app, [first], { stage: "passed" });
    const goOn = await takeUpTurn(app, first, ENTERS_WITH_OTHERS);
    const head = app.world.memory.headOf(first);
    expect(await goOn()).toEqual({
      type: "ReportIntegration",
      outcome: { kind: "merged", commit: head, enteredWith: [], trunkMovedTo: head },
    });
    expect(app.world.trunk).toBe(head);
  });

  it("gives no answer of the remote about the last when all were stopped during its round", async () => {
    let isRemoteAway = true;
    const shop = await letBatchBeJudged(
      PAIR,
      { project: PROJECT_CHECKED_ONCE_WHOLE },
      {
        remote: () => {
          if (isRemoteAway) throw new Error("The remote did not answer.");
          return { kind: "passed" };
        },
      },
    );
    const { app, judgements } = shop;
    await shop.goOn();
    isRemoteAway = false;
    const pending = await findWorkNotBegun(app, second);
    const turn = await app.store.transaction((tx) => takeTurnInEntryBatch(tx, pending, app.policy));
    if (turn === undefined) throw new Error("It is not the turn of the last.");
    expect([pending.effect.kind, turn.kind]).toEqual(["AwaitChecks", "is_judged_for_all"]);
    const goOn = await takeUpTurn(app, second, turn);
    const { keepFilesPassedByRemoteChecks } = app.world;
    app.world.keepFilesPassedByRemoteChecks = async (...passed) => {
      await cancelBoth(app);
      return keepFilesPassedByRemoteChecks(...passed);
    };
    expect(await goOn()).toEqual(TURN_ENDED);
    expect(judgements.at(-1)).toEqual({ asked: "remote", holds: PAIR });
    expect(await readEntriesInLog(app)).toEqual([]);
  });
});
