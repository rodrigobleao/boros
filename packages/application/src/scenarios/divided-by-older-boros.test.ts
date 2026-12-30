import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import {
  bodiesOf,
  carryingAtMost,
  firstPart,
  INTENT,
  secondPart,
  shop,
  streamsIn,
  thirdPart,
  threeSteps,
} from "../testing/divided.ts";
import { testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { statusOf } from "../testing/requests.ts";
import { stored } from "../testing/stored.ts";

const PARTS = [firstPart, secondPart, thirdPart];
const [model, endpoint, page] = threeSteps;

const openingsOfParts = [
  { type: "StreamPlanned", intent: INTENT, plan: [model], part: { original: shop, number: 1, count: 3 } },
  {
    type: "StreamPlanned",
    intent: INTENT,
    plan: [endpoint],
    after: [firstPart],
    part: { original: shop, number: 2, count: 3 },
  },
  {
    type: "StreamPlanned",
    intent: INTENT,
    plan: [page],
    after: [secondPart],
    part: { original: shop, number: 3, count: 3 },
  },
];

const logOfOriginal = [
  { type: "StreamPlanned", intent: INTENT, plan: threeSteps },
  { type: "StreamDivided", parts: PARTS },
];

async function storeLeftByOlderBoros(): Promise<MemoryStore> {
  const store = new MemoryStore();
  await store.transaction(async (tx) => {
    await tx.append(logOfOriginal.map((body, index) => stored(shop, index + 1, 1, body)));
    await tx.setOpen(shop, false);
    for (const [index, part] of PARTS.entries())
      await tx.append([stored(part, 1, 1, openingsOfParts[index])]);
  });
  return store;
}

describe("a log divided by an older boros, which does not say how many steps each part holds", () => {
  it.each([1, 2, undefined])(
    "is worked to the end under a limit of %s: no other stream, each part with its own step, in order",
    async (limit) => {
      const app = testApplication({ store: await storeLeftByOlderBoros(), policy: carryingAtMost(limit) });
      await runUntilIdle(app);

      expect(await streamsIn(app)).toEqual([shop, ...PARTS]);
      expect(await bodiesOf(app, shop)).toStrictEqual(logOfOriginal);
      expect(await statusOf(app, shop)).toStrictEqual({ status: "divided", parts: PARTS });
      for (const [index, part] of PARTS.entries()) {
        const planned = (await bodiesOf(app, part)).filter(({ type }) => type === "StreamPlanned");
        expect(planned).toStrictEqual([openingsOfParts[index]]);
        expect((await statusOf(app, part)).status).toBe("merged");
      }
      expect(app.world.log.filter((line) => /^(run|merge) /.test(line))).toEqual(
        PARTS.flatMap((part) => [`run ${part} step 0 attempt 1`, `merge ${part}`]),
      );
    },
  );
});
