import { type StreamId, StreamIdSchema } from "@boros/kernel";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { nextWake, runUntilIdle, startReadyStreams } from "../../service/run.ts";
import { ask, carryingAtMost, streamsIn } from "../../testing/divided.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { drainOn, liftDrainOn, ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import { historyOf, statusOf, twoSteps } from "../../testing/requests.ts";

const RUNS = 40;

type RequestAsked = {
  readonly id: string;
  readonly after: readonly string[];
  readonly parts: readonly string[];
};

const requests: fc.Arbitrary<RequestAsked[]> = fc
  .array(
    fc.record({ earlier: fc.uniqueArray(fc.nat({ max: 3 }), { maxLength: 2 }), isDivided: fc.boolean() }),
    { minLength: 1, maxLength: 4 },
  )
  .map((all) =>
    all.map(({ earlier, isDivided }, index) => ({
      id: `asked-${index}`,
      after: earlier.filter((other) => other < index).map((other) => `asked-${other}`),
      parts: isDivided ? [`asked-${index}-1`, `asked-${index}-2`] : [],
    })),
  );

const installation = requests.chain((all) =>
  fc.record({
    all: fc.constant(all),
    names: fc.oneof(fc.constant([]), fc.subarray(all.flatMap(({ id, parts }) => [id, ...parts]))),
    places: fc.constantFrom(1, 3),
    hasWorkUnderWay: fc.boolean(),
  }),
);

function listWhatMayEnter(all: readonly RequestAsked[], names: readonly string[]): Set<string> {
  const requested = new Map(all.map((request) => [request.id, request]));
  const wholeRequest = (id: string): string[] => {
    const { after = [], parts = [] } = requested.get(id) ?? {};
    return [...after.flatMap(wholeRequest), ...(parts.length === 0 ? [id] : parts)];
  };
  const upToPart = ({ after, parts }: RequestAsked, part: string) => [
    ...after.flatMap(wholeRequest),
    ...parts.slice(0, parts.indexOf(part) + 1),
  ];
  const upToName = (name: string): string[] => {
    const divided = all.find(({ parts }) => parts.includes(name));
    return divided ? upToPart(divided, name) : wholeRequest(name);
  };
  return new Set(names.flatMap(upToName));
}

async function askAll(app: TestApplication, all: readonly RequestAsked[]): Promise<void> {
  for (const { id, after, parts } of all) {
    const steps = parts.length === 0 ? twoSteps.slice(0, 1) : twoSteps;
    const asked = { steps, ...(after.length === 0 ? {} : { after }) };
    expect((await ask(app, StreamIdSchema.parse(id), asked)).kind).toBe("accepted");
  }
}

async function readHistories(app: TestApplication) {
  const histories = new Map<StreamId, Awaited<ReturnType<typeof historyOf>>>();
  for (const id of await streamsIn(app)) histories.set(id, await historyOf(app, id));
  return histories;
}

function listStarts(store: MemoryStore): StreamId[] {
  const starts = store.allEvents().filter(({ body }) => body.type === "RunStarted");
  return starts.map(({ meta }) => meta.stream);
}

async function installationAsked({ all, places }: { all: readonly RequestAsked[]; places: number }) {
  const store = new MemoryStore();
  const policy = { ...carryingAtMost(1, TEST_POLICY), maxConcurrentStreams: places };
  const app = testApplication({ store, policy });
  await askAll(app, all);
  return { app, store };
}

async function expectEveryStreamInTrunk(app: TestApplication): Promise<void> {
  for (const id of await streamsIn(app))
    expect(["merged", "divided"]).toContain((await statusOf(app, id)).status);
}

describe("a drain and its way back, over any streams with what they come after, parts and names", () => {
  it("start only what is named and what it comes after, leave every other log as it was, and then start the rest in the order it had", async () => {
    const reached = new Set<string>();
    await fc.assert(
      fc.asyncProperty(installation, async ({ all, names, places, hasWorkUnderWay }) => {
        const { app, store } = await installationAsked({ all, places });
        if (hasWorkUnderWay) await startReadyStreams(app);
        const before = await readHistories(app);
        const startedBefore = listStarts(store);
        const mayEnter = new Set<string>([...startedBefore, ...listWhatMayEnter(all, names)]);
        const original = new Set<string>(all.filter(({ parts }) => parts.length > 0).map(({ id }) => id));
        const waiting = [...before].filter(([id]) => !mayEnter.has(id) && !original.has(id));

        await drainOn(app, ON_SHOP, ...names);
        expect(await readHistories(app)).toEqual(before);
        await runUntilIdle(app);
        expect(new Set(listStarts(store))).toEqual(mayEnter);
        const drained = await readHistories(app);
        expect([...drained].filter(([id]) => waiting.some(([held]) => held === id))).toEqual(waiting);
        expect(await nextWake(app)).toBeUndefined();

        await liftDrainOn(app, ON_SHOP);
        expect(await readHistories(app)).toEqual(drained);
        await runUntilIdle(app);
        await expectEveryStreamInTrunk(app);
        const startsOnceLifted = listStarts(store).slice(mayEnter.size);
        const inOrderOfPlaces = places === 1 ? startsOnceLifted : startsOnceLifted.toSorted();
        expect(inOrderOfPlaces).toEqual(waiting.map(([id]) => id));

        const others = waiting.length > 0 ? "others waited" : "none waited";
        reached.add(`${startedBefore.length > 0 ? "some" : "none"} had started, and ${others}`);
        reached.add(`${names.length > 0 ? "some" : "none"} were named, and ${others}`);
      }),
      { numRuns: RUNS },
    );
    expect([...reached]).toEqual(
      expect.arrayContaining([
        "some had started, and others waited",
        "none had started, and others waited",
        "some were named, and others waited",
        "none were named, and others waited",
      ]),
    );
  });
});
