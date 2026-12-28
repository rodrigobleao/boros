import { InstantSchema, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { DISK_LOOK_AGAIN_MS } from "../../installation/disk.ts";
import { logOf } from "../../log/log.ts";
import { nextWake, runUntilIdle, startReadyStreams } from "../../service/run.ts";
import { eventTypesOf, parksOf, waiting } from "../../testing/after.ts";
import { handClock } from "../../testing/clocks.ts";
import { FakeDisk } from "../../testing/disk.ts";
import {
  answerPlanning,
  ask,
  askOneStepAfter,
  carryingAtMost,
  firstPart,
  recordedIn,
  secondPart,
  shop,
  thirdPart,
  threeSteps,
} from "../../testing/divided.ts";
import { NO_REPLAN_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { historyOf, statusOf, tell } from "../../testing/requests.ts";
import { spoil } from "../../testing/unreadable.ts";
import { addNamedStreamsToSnapshots } from "../after.ts";

const SHORT_BYTES = 3_500_000_000;
const PARTS = [firstPart, secondPart, thirdPart];
const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
const resume = { type: "ResumeStream" } as const;

function dividingApplication() {
  const store = new MemoryStore();
  const policy = carryingAtMost(1, NO_REPLAN_POLICY);
  return { store, app: testApplication({ store, policy, clock: handClock() }) };
}

const askInParts = (app: TestApplication) => ask(app, shop, { steps: threeSteps });

function refuseWorkOf(app: TestApplication, refused: StreamId): void {
  app.world.onGates = ({ workspace }) =>
    workspace.stream === refused ? { kind: "failed", gate: "tests", detail: "1 failed" } : { kind: "passed" };
}

const parkedNaming = (detail: string, cameAfter: StreamId, chainRoot?: StreamId) => ({
  type: "StreamParked",
  reason: "after_ended",
  detail,
  cameAfter,
  ...(chainRoot === undefined ? {} : { chainRoot }),
});

describe("a stream that comes after one whose plan was divided", () => {
  it.each<{ asked: string; prepare: (app: TestApplication) => Promise<unknown> }>([
    {
      asked: "before a planner wrote the plan that is divided",
      prepare: async (app) => {
        answerPlanning(app);
        await ask(app, shop);
        await askOneStepAfter(app, waiting, [shop]);
      },
    },
    {
      asked: "after the division",
      prepare: async (app) => {
        await askInParts(app);
        await askOneStepAfter(app, waiting, [shop]);
      },
    },
  ])(
    "starts once the last part is in the trunk, with nothing written on it, when it was asked $asked",
    async ({ prepare }) => {
      const { app, store } = dividingApplication();
      await prepare(app);
      await runUntilIdle(app);

      const recorded = recordedIn(store);
      const lastEntry = recorded.indexOf(`${thirdPart} StreamMerged`);
      expect(lastEntry).toBeGreaterThan(0);
      expect(recorded.indexOf(`${waiting} RunStarted`)).toBeGreaterThan(lastEntry);
      expect((await eventTypesOf(app, waiting)).slice(0, 2)).toEqual(["StreamPlanned", "RunStarted"]);
      expect((await statusOf(app, waiting)).status).toBe("merged");
    },
  );

  it("is still to start at each run of each part, whichever parts are in the trunk by then", async () => {
    const { app } = dividingApplication();
    await askInParts(app);
    await askOneStepAfter(app, waiting, [shop]);
    const seen: string[] = [];
    app.world.onRun = async ({ run }) => {
      seen.push(`${run.stream}, while the other is ${(await statusOf(app, waiting)).status}`);
      return { kind: "succeeded", summary: "done" };
    };
    await runUntilIdle(app);
    expect(seen).toEqual([
      ...PARTS.map((part) => `${part}, while the other is ready`),
      "waits-for-it, while the other is running",
    ]);
  });

  it("waits on the last part once when it names that part too", async () => {
    const { app } = dividingApplication();
    await askInParts(app);
    await askOneStepAfter(app, waiting, [shop, thirdPart]);
    const seen = await app.store.transaction(async (tx) =>
      addNamedStreamsToSnapshots(tx, [{ id: waiting, ...(await logOf(tx, waiting)) }], app.policy),
    );
    expect(seen.map((each) => ("after" in each ? each.after : undefined))).toMatchObject([
      [{ id: thirdPart, state: { status: "ready" }, willBeTakenUpAgain: false }],
    ]);
  });

  it("wakes the work for its start only when the last part is merged and the disk alone holds it back", async () => {
    const { app } = dividingApplication();
    await askInParts(app);
    await runUntilIdle(app);
    expect((await statusOf(app, thirdPart)).status).toBe("merged");
    await askOneStepAfter(app, waiting, [shop]);

    const seen = await runUntilIdle({ ...app, disk: new FakeDisk(SHORT_BYTES) });
    expect((await statusOf(app, waiting)).status).toBe("ready");
    const lookAgainAt = InstantSchema.parse(app.clock.now() + DISK_LOOK_AGAIN_MS);
    expect(await nextWake(app, undefined, seen)).toBe(lookAgainAt);

    const ended = dividingApplication().app;
    refuseWorkOf(ended, thirdPart);
    await askInParts(ended);
    await runUntilIdle(ended);
    await askOneStepAfter(ended, waiting, [shop]);
    expect(await nextWake(ended, undefined, seen)).toBeUndefined();
  });
});

describe("a part of a divided plan that ends short of the trunk", () => {
  it("parks the parts after it and whoever waits on the last one in one pass, and all go on once it is taken up", async () => {
    const { app } = dividingApplication();
    refuseWorkOf(app, firstPart);
    answerPlanning(app);
    await ask(app, shop);
    await askOneStepAfter(app, waiting, [shop]);
    await runUntilIdle(app);

    const words = "which this one was to come after, is parked.";
    const root = `The first of its chain, the stream ${firstPart}, is parked.`;
    expect(await statusOf(app, firstPart)).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
    expect(await parksOf(app, secondPart)).toStrictEqual([
      parkedNaming(`The stream ${firstPart}, ${words}`, firstPart),
    ]);
    expect(await parksOf(app, thirdPart)).toStrictEqual([
      parkedNaming(`The stream ${secondPart}, ${words} ${root}`, secondPart, firstPart),
    ]);
    expect(await parksOf(app, waiting)).toStrictEqual([
      parkedNaming(`The stream ${thirdPart}, ${words} ${root}`, thirdPart, firstPart),
    ]);
    const settled = await Promise.all([...PARTS, waiting].map((id) => historyOf(app, id)));
    await runUntilIdle(app);
    expect(await Promise.all([...PARTS, waiting].map((id) => historyOf(app, id)))).toStrictEqual(settled);

    app.world.onGates = () => ({ kind: "passed" });
    await tell(app, firstPart, resume);
    expect(await startReadyStreams(app)).toBe(1);
    for (const id of [secondPart, thirdPart, waiting]) expect((await statusOf(app, id)).status).toBe("ready");
    await runUntilIdle(app);
    for (const id of [...PARTS, waiting]) {
      expect((await statusOf(app, id)).status).toBe("merged");
      expect((await parksOf(app, id)).length).toBe(1);
    }
  });

  it("leaves who waits on the original parked after the part whose log cannot be read", async () => {
    const { app, store } = dividingApplication();
    await askInParts(app);
    await askOneStepAfter(app, waiting, [shop]);
    await spoil(store, thirdPart);
    await startReadyStreams(app);
    expect(await parksOf(app, waiting)).toStrictEqual([
      parkedNaming(
        `The stream ${thirdPart}, which this one was to come after, has a log that cannot be read.`,
        thirdPart,
      ),
    ]);
  });
});

describe("a stream parked because the one it names was cancelled before its planning", () => {
  it("is taken up when that one goes on and is divided, and waits on its last part", async () => {
    const { app } = dividingApplication();
    answerPlanning(app);
    await ask(app, shop);
    await askOneStepAfter(app, waiting, [shop]);
    await tell(app, shop, cancel);
    await runUntilIdle(app);
    expect(await parksOf(app, waiting)).toMatchObject([{ cameAfter: shop }]);

    refuseWorkOf(app, thirdPart);
    await tell(app, shop, resume);
    await runUntilIdle(app);
    expect((await parksOf(app, waiting)).slice(1)).toMatchObject([{ cameAfter: thirdPart }]);

    app.world.onGates = () => ({ kind: "passed" });
    await tell(app, thirdPart, resume);
    await runUntilIdle(app);
    expect((await statusOf(app, waiting)).status).toBe("merged");
  });
});
