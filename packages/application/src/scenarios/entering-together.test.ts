import type { StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { readKnown } from "../testing/batches-kept.ts";
import { readEntriesInLog } from "../testing/entering-batch.ts";
import {
  ahead,
  EVERY_CHECK,
  listEntered,
  listOrderOfEntry,
  nameStreams,
  openShopBehindOne,
} from "../testing/entries-watched.ts";
import { kindsInLogOf, REFUSED_FOR_CERTAIN } from "../testing/entry-line.ts";
import type { TestApplication } from "../testing/fakes.ts";
import { readKindsOfEach } from "../testing/judged-batch.ts";
import { statusOf } from "../testing/requests.ts";

const THREE = nameStreams(3);
const PASSED = { kind: "passed" } as const;

async function expectNobodyCharged(app: TestApplication, streams: readonly StreamId[]): Promise<void> {
  for (const stream of streams) {
    const kinds = await kindsInLogOf(app, stream);
    for (const charge of ["GatesFailed", "GatesAskedAgain", "StepRetryGranted"])
      expect(kinds).not.toContain(charge);
  }
}

describe("a policy that lets three streams enter together", () => {
  it("has them enter with one round at the remote, one of the unheld gates and one move of the trunk", async () => {
    const { app, watched, goOn } = await openShopBehindOne(THREE, 3);
    await goOn();

    expect(watched.rounds).toEqual([
      { asked: "remote", holds: THREE },
      { asked: "sandbox", holds: THREE },
    ]);
    expect(watched.moves).toEqual([
      { entered: [ahead], passed: EVERY_CHECK },
      { entered: THREE, passed: EVERY_CHECK },
    ]);
    const entries = await readEntriesInLog(app);
    expect(entries.map(({ stream, enteredWith }) => [stream, enteredWith])).toEqual([
      [ahead, undefined],
      ...THREE.map((stream) => [stream, THREE.filter((other) => other !== stream)]),
    ]);
    expect(new Set(entries.map(({ commit }) => commit)).size).toBe(entries.length);
    await expectNobodyCharged(app, THREE);
  });

  it("puts no more than three in one batch, and the others in the next", async () => {
    const { app, watched, goOn } = await openShopBehindOne(nameStreams(5), 3);
    await goOn();
    const [one, two, three, four, five] = nameStreams(5);
    expect(listEntered(watched)).toEqual([[ahead], [one, two, three], [four, five]]);
    expect(await listOrderOfEntry(app)).toEqual([ahead, ...nameStreams(5)]);
  });

  it("goes on without one that clashes and one that fails its gates, and each enters later", async () => {
    const streams = nameStreams(4);
    const [clean, clashing, failing, last] = streams;
    if (!clean || !clashing || !failing || !last) throw new Error("There are not four.");
    const { app, watched, goOn } = await openShopBehindOne(streams, 4, [clean, clashing]);
    watched.onGate = (gate, holds, stream) => {
      const isInBatch = gate === "tests" && stream === failing && holds.includes(clean);
      return isInBatch ? { kind: "refused", printed: "it does not add up" } : PASSED;
    };
    await goOn();

    expect(listEntered(watched).slice(0, 2)).toEqual([[ahead], [clean, last]]);
    expect(watched.rounds.slice(0, 2)).toEqual([
      { asked: "remote", holds: [clean, last] },
      { asked: "sandbox", holds: [clean, last] },
    ]);
    await expectNobodyCharged(app, [clean, last]);
    const kinds = await readKindsOfEach(app, [clashing, failing]);
    expect(kinds[clashing]?.filter((kind) => kind === "StepRetryGranted")).toHaveLength(1);
    expect(kinds[clashing]).not.toContain("GatesFailed");
    expect(kinds[failing]?.filter((kind) => kind === "GatesFailed")).toHaveLength(1);
    for (const stream of streams) expect((await statusOf(app, stream)).status).toBe("merged");
    for (const { passed } of watched.moves) expect(passed).toEqual(EVERY_CHECK);
  });

  it.each(["remote", "sandbox"] as const)(
    "has those of a round that %s refuses enter alone, charged nothing, and then two and three together",
    async (refusing) => {
      const streams = nameStreams(8);
      const [one, two, three, four, five, six, seven, eight] = streams;
      const { app, watched, goOn } = await openShopBehindOne(streams, 3);
      const isRefused = (holds: readonly StreamId[]) =>
        holds.length === 3 && holds.includes(THREE[0] ?? ahead);
      watched.onRemote = (holds) =>
        refusing === "remote" && isRefused(holds) ? REFUSED_FOR_CERTAIN : PASSED;
      watched.onGate = (gate, holds) =>
        gate === refusing && isRefused(holds) ? { kind: "refused", printed: "nothing held it" } : PASSED;
      await goOn();

      expect(listEntered(watched)).toEqual([
        [ahead],
        [one],
        [two],
        [three],
        [four, five],
        [six, seven, eight],
      ]);
      expect(await listOrderOfEntry(app)).toEqual([ahead, ...streams]);
      for (const { passed } of watched.moves) expect(passed).toEqual(EVERY_CHECK);
      await expectNobodyCharged(app, streams);
      expect((await readKnown(app))?.alone).toEqual([]);
    },
  );
});
