import { PolicySchema, StreamIdSchema } from "@boros/kernel";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { ask, streamsIn } from "../../testing/divided.ts";
import { entriesInOrder } from "../../testing/entry-line.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { ON_INSTALLATION, ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import {
  liftPauseOn,
  pauseOn,
  readWhatPauseKeeps,
  StoreAskedBeforeTransaction,
} from "../../testing/pauses-given.ts";
import { statusOf, twoSteps } from "../../testing/requests.ts";
import type { ScopeOfOrder } from "../order-to-hold-back.ts";

const RUNS = 20;
const LATEST_TRANSACTION = 160;

const installation = fc.record({
  requests: fc.array(fc.record({ steps: fc.constantFrom(1, 2), comesAfterLast: fc.boolean() }), {
    minLength: 1,
    maxLength: 3,
  }),
  places: fc.constantFrom(1, 3),
  scope: fc.constantFrom(ON_SHOP, ON_INSTALLATION),
  pausedBefore: fc.integer({ min: 1, max: LATEST_TRANSACTION }),
  timesGiven: fc.constantFrom(1, 2),
});

type Asked = { readonly steps: number; readonly comesAfterLast: boolean };

async function shopAsked(requests: readonly Asked[], places: number) {
  const app = testApplication({
    policy: PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: places }),
  });
  for (const [index, { steps, comesAfterLast }] of requests.entries()) {
    const after = comesAfterLast && index > 0 ? { after: [`asked-${index - 1}`] } : {};
    const id = StreamIdSchema.parse(`asked-${index}`);
    expect((await ask(app, id, { steps: twoSteps.slice(0, steps), ...after })).kind).toBe("accepted");
  }
  return app;
}

type Case = {
  readonly requests: readonly Asked[];
  readonly places: number;
  readonly scope: ScopeOfOrder;
  readonly pausedBefore: number;
  readonly timesGiven: number;
};

async function workUntilPausedBefore(app: TestApplication, { scope, pausedBefore }: Case) {
  const pause = () => pauseOn(app, scope);
  const store = new StoreAskedBeforeTransaction(app.store, pausedBefore, pause);
  await runUntilIdle({ ...app, store });
  if (store.transactions < pausedBefore) await pause();
}

async function liftAndPauseAgain(app: TestApplication, { scope, timesGiven }: Case) {
  const kept = await readWhatPauseKeeps(app);
  for (let time = 1; time <= timesGiven; time++) {
    if (time > 1) await pauseOn(app, scope);
    await runUntilIdle(app);
    expect(await readWhatPauseKeeps(app)).toEqual(kept);
    expect(await nextWake(app)).toBeUndefined();
    await liftPauseOn(app, scope);
    expect(await readWhatPauseKeeps(app)).toEqual(kept);
  }
  return kept;
}

async function expectEachStreamEnteredAtOnce(app: TestApplication): Promise<void> {
  for (const id of await streamsIn(app)) expect((await statusOf(app, id)).status).toBe("merged");
  expect(new Set(app.world.requests.map(({ attempt }) => attempt))).toEqual(new Set([1]));
}

describe("a pause and its way back, over any streams and at any moment of their work", () => {
  it("leave each log, each pending effect and its count of failures as they were, and the streams then enter in the order they had", async () => {
    const reached = new Set<string>();
    await fc.assert(
      fc.asyncProperty(installation, async (asked) => {
        const { requests, places } = asked;
        const neverPaused = await shopAsked(requests, places);
        await runUntilIdle(neverPaused);

        const app = await shopAsked(requests, places);
        await workUntilPausedBefore(app, asked);
        const { pending, failures } = await liftAndPauseAgain(app, asked);
        expect(failures).toEqual(pending.map(() => 0));
        for (const { effect } of pending) reached.add(effect.kind);

        await runUntilIdle(app);
        await expectEachStreamEnteredAtOnce(app);
        expect(app.world.requests).toHaveLength(neverPaused.world.requests.length);
        if (places === 1) expect(entriesInOrder(app)).toEqual(entriesInOrder(neverPaused));
      }),
      { numRuns: RUNS },
    );
    expect(reached.size).toBeGreaterThan(1);
  });
});
