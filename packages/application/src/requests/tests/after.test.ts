import { ABSENT, MS_PER_MINUTE, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { WorkStore } from "../../ports.ts";
import { nextWake, runUntilIdle, startReadyStreams } from "../../service/run.ts";
import { askStreamAfter, eventTypesOf, named, parksOf, waiting } from "../../testing/after.ts";
import { handClock } from "../../testing/clocks.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { oneStep, plan, statusOf, twoSteps } from "../../testing/requests.ts";
import { spoil } from "../../testing/unreadable.ts";
import { addNamedStreamsToSnapshots } from "../after.ts";

const third = StreamIdSchema.parse("the-third");
const REVISIT_WAIT_MS = 10 * MS_PER_MINUTE;

function failIntegrationOf(app: TestApplication, failing: StreamId): void {
  app.world.onIntegrate = (stream) => {
    if (stream === failing) throw new Error("The remote did not answer.");
    return undefined;
  };
}

const isWorkOf = (id: StreamId) => (line: string) => line.split(" ").includes(id);

describe("a stream that names another, while the other is on its way", () => {
  it.each(["with its steps", "with none"] as const)(
    "is asked %s and is neither planned nor run before the other is merged, and starts in the pass after",
    async (asked) => {
      const app = testApplication({ clock: handClock() });
      const seenWhileTheOtherWorks: string[][] = [];
      app.world.onRun = async ({ workspace }) => {
        if (workspace.stream === named) seenWhileTheOtherWorks.push(await eventTypesOf(app, waiting));
        return { kind: "succeeded", summary: "done" };
      };
      await plan(app, named, twoSteps);
      await askStreamAfter(app, waiting, [named], asked);
      const [opening] = await eventTypesOf(app, waiting);

      await runUntilIdle(app);

      expect(seenWhileTheOtherWorks).toEqual([[opening], [opening]]);
      const { log } = app.world;
      expect(log.findIndex(isWorkOf(waiting))).toBe(log.indexOf(`merge ${named}`) + 1);
      expect((await statusOf(app, waiting)).status).toBe("merged");
      expect(await parksOf(app, waiting)).toEqual([]);
    },
  );

  it("waits for every stream that it names, and keeps no later stream from starting", async () => {
    const app = testApplication({ clock: handClock() });
    const second = StreamIdSchema.parse("named-second");
    await plan(app, named, oneStep);
    await runUntilIdle(app);
    await plan(app, second, oneStep);
    await askStreamAfter(app, waiting, [named, second]);
    await plan(app, third, oneStep);

    expect(await startReadyStreams(app)).toBe(2);
    expect((await statusOf(app, waiting)).status).toBe("ready");
    expect((await statusOf(app, third)).status).toBe("running");

    await runUntilIdle(app);
    expect((await statusOf(app, waiting)).status).toBe("merged");
  });

  it("reads the other from the open streams that the pass already read, and not from its log again", async () => {
    const store = new MemoryStore();
    const read: StreamId[] = [];
    const noting: WorkStore = {
      close: () => store.close(),
      transaction: (work) =>
        store.transaction((tx) => {
          const eventsOf = (id: StreamId) => {
            read.push(id);
            return tx.eventsOf(id);
          };
          return work({ ...tx, eventsOf });
        }),
    };
    const app = testApplication({ store });
    await plan(app, named, oneStep);
    await startReadyStreams(app);
    await askStreamAfter(app, waiting, [named]);

    await startReadyStreams({ ...app, store: noting });
    expect(read).toEqual([named, waiting]);

    read.length = 0;
    await nextWake({ ...app, store: noting });
    expect(read).toEqual([named, waiting]);
  });

  it("goes on waiting while the other is parked for a passing reason that boros still takes up again", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    failIntegrationOf(app, named);
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [named]);
    await runPastPauses(app, clock);

    expect(await statusOf(app, named)).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(await eventTypesOf(app, waiting)).toEqual(["StreamPlanned"]);
    expect(await nextWake(app)).toBe(clock.now() + REVISIT_WAIT_MS);

    app.world.onIntegrate = () => undefined;
    clock.advance(REVISIT_WAIT_MS);
    await runPastPauses(app, clock);
    expect((await statusOf(app, named)).status).toBe("merged");
    expect((await statusOf(app, waiting)).status).toBe("merged");
  });

  it("is parked once boros has taken the other up as many times as the policy says", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    failIntegrationOf(app, named);
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [named]);
    await runPastPauses(app, clock);
    for (const parks of [0, 1]) {
      clock.advance(REVISIT_WAIT_MS);
      await runPastPauses(app, clock);
      expect(await parksOf(app, waiting)).toHaveLength(parks);
    }
    expect(await nextWake(app)).toBeUndefined();
  });
});

describe("a stream that names another, once it has started", () => {
  it.each([
    { asked: "with its steps", started: "RunStarted" },
    { asked: "with none", started: "PlanningStarted" },
  ] as const)("asked $asked, no longer reads the other after its $started", async ({ asked, started }) => {
    const app = testApplication({ clock: handClock() });
    await plan(app, named, oneStep);
    await runUntilIdle(app);
    await askStreamAfter(app, waiting, [named], asked);
    expect(await startReadyStreams(app)).toBe(1);
    expect((await eventTypesOf(app, waiting)).slice(1)).toEqual([started]);
    await spoil(app.store, named);

    await runUntilIdle(app);

    expect((await statusOf(app, waiting)).status).toBe("merged");
  });
});

describe("a stream of which the log holds no event", () => {
  it("comes after none, so its snapshot names none", async () => {
    const empty = { id: waiting, history: [], state: ABSENT };
    const snapshots = await testApplication({}).store.transaction((tx) =>
      addNamedStreamsToSnapshots(tx, [empty], TEST_POLICY),
    );
    expect(snapshots).toStrictEqual([{ ...empty, after: [] }]);
  });
});
