import { PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ScopeOfOrder } from "../../orders/order-to-hold-back.ts";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { DONE } from "../../testing/endings.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { ON_INSTALLATION, ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import {
  liftPauseOn,
  pauseAndEndWorkOn,
  readWhatPauseKeeps,
  StoreAskedBeforeTransaction,
} from "../../testing/pauses-given.ts";
import { plan, statusOf, twoSteps } from "../../testing/requests.ts";

const RUNS = 25;
const LATEST_TRANSACTION = 220;
const TURNS_OF_THE_SHORTEST_RUN = 60;
const TURNS_MORE_OF_EACH_STREAM = 400;

const LIVES = ["enters", "refused_once", "never_passes", "blocked"] as const;
type Life = (typeof LIVES)[number];

const installation = fc.record({
  streams: fc.array(fc.record({ life: fc.constantFrom(...LIVES), steps: fc.constantFrom(1, 2) }), {
    minLength: 1,
    maxLength: 3,
  }),
  places: fc.constantFrom(1, 3),
  scope: fc.constantFrom<ScopeOfOrder>(ON_SHOP, ON_INSTALLATION),
  pausedBefore: fc.array(fc.integer({ min: 1, max: LATEST_TRANSACTION }), { minLength: 1, maxLength: 2 }),
});

type Asked = { readonly life: Life; readonly steps: number };

const nameOfStream = (index: number) => StreamIdSchema.parse(`asked-${index}`);

async function shopWith(streams: readonly Asked[], places: number) {
  const app = testApplication({
    policy: PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: places }),
  });
  const lives = new Map<StreamId, Life>(streams.map(({ life }, index) => [nameOfStream(index), life]));
  let gatesStarted = 0;
  const attemptOfLastRun = new Map<StreamId, number>();
  app.world.onRun = async ({ workspace: { stream }, attempt }) => {
    attemptOfLastRun.set(stream, attempt);
    const turns = TURNS_OF_THE_SHORTEST_RUN + TURNS_MORE_OF_EACH_STREAM * [...lives.keys()].indexOf(stream);
    for (let turn = 0; turn < turns; turn++) await Promise.resolve();
    return lives.get(stream) === "blocked" ? { kind: "failed", why: "It is blocked." } : DONE;
  };
  app.world.onGate = (_gate, _seen, { workspace: { stream } }) => {
    gatesStarted += 1;
    const life = lives.get(stream);
    const isRefused =
      life === "never_passes" || (life === "refused_once" && attemptOfLastRun.get(stream) === 1);
    return isRefused ? { kind: "refused", printed: "1 failed" } : { kind: "passed" };
  };
  for (const [index, { steps }] of streams.entries())
    await plan(app, nameOfStream(index), twoSteps.slice(0, steps));
  return { app, countStarted: () => [app.world.requests.length, gatesStarted] };
}

async function readEnds(app: TestApplication, streams: readonly Asked[]) {
  const ends = [];
  for (const index of streams.keys()) {
    const id = nameOfStream(index);
    const { status } = await statusOf(app, id);
    const runs = app.world.requests
      .filter(({ workspace }) => workspace.stream === id)
      .map(({ run }) => run.id);
    ends.push({ status, runs: new Set(runs).size });
  }
  return ends;
}

describe("a pause that ends what is under way, over streams in any state", () => {
  it("lets no session and no gate start, and after the way back each stream reaches the end it would have reached", async () => {
    let ended = 0;
    const endsReached = new Set<string>();
    await fc.assert(
      fc.asyncProperty(installation, async ({ streams, places, scope, pausedBefore }) => {
        const neverPaused = await shopWith(streams, places);
        await runUntilIdle(neverPaused.app);

        const { app, countStarted } = await shopWith(streams, places);
        for (const transaction of pausedBefore) {
          let started: number[] | undefined;
          const pause = async () => {
            ended += (await pauseAndEndWorkOn(app, scope)).ended;
            started = countStarted();
          };
          const store = new StoreAskedBeforeTransaction(app.store, transaction, pause);
          await runUntilIdle({ ...app, store });
          if (started === undefined) await pause();
          const kept = await readWhatPauseKeeps(app);
          await runUntilIdle(app);
          expect(countStarted()).toEqual(started);
          expect(await app.world.list()).toEqual([]);
          expect(await readWhatPauseKeeps(app)).toEqual(kept);
          expect(kept.failures).toEqual(kept.pending.map(() => 0));
          expect(await nextWake(app)).toBeUndefined();
          await liftPauseOn(app, scope);
        }
        await runUntilIdle(app);
        const ends = await readEnds(app, streams);
        expect(ends).toEqual(await readEnds(neverPaused.app, streams));
        for (const { status } of ends) endsReached.add(status);
      }),
      { numRuns: RUNS },
    );
    expect(ended).toBeGreaterThan(0);
    expect([...endsReached].toSorted()).toEqual(["merged", "parked"]);
  });
});
