import { MS_PER_DAY, MS_PER_MINUTE, PolicySchema, ProjectIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { WorkStore } from "../../ports.ts";
import { runUntilIdle } from "../../service/run.ts";
import { CALLS_OF_A_PLANNING } from "../../testing/calls.ts";
import { handClock, sequentialIds } from "../../testing/clocks.ts";
import { mortal } from "../../testing/deaths.ts";
import { FakeWorld, TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { oneStep, open, plan, statusOf, stream } from "../../testing/requests.ts";
import { endOfRun, storeWith, streamWhoseRunEnded, toldOfOneRun } from "../../testing/run-times.ts";
import { spoil } from "../../testing/unreadable.ts";

const RUN_MINUTES = 45;
const NOW = 100 * MS_PER_DAY;
const FIRST_INSTANT_OF_WINDOW = NOW - 7 * MS_PER_DAY;

const policy = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  budget: { runMinutes: RUN_MINUTES },
});

const minutes = (count: number) => ({ durationMs: count * MS_PER_MINUTE });

const EARLIER_RUNS = [
  streamWhoseRunEnded("short", FIRST_INSTANT_OF_WINDOW, endOfRun("RunSucceeded", minutes(10))),
  streamWhoseRunEnded("middle", NOW - MS_PER_DAY, endOfRun("RunFailed", minutes(20))),
  streamWhoseRunEnded("long", NOW - MS_PER_DAY, endOfRun("RunPastLimit", minutes(RUN_MINUTES))),
];
const RUN_BEFORE_THE_WINDOW = streamWhoseRunEnded(
  "too-old",
  FIRST_INSTANT_OF_WINDOW - 1,
  endOfRun("RunPastLimit", minutes(RUN_MINUTES)),
);
const RUN_OF_ANOTHER_PROJECT = streamWhoseRunEnded(
  "of-the-blog",
  NOW - MS_PER_DAY,
  endOfRun("RunPastLimit", minutes(RUN_MINUTES)),
).map(({ meta, body }) => ({ meta: { ...meta, project: ProjectIdSchema.parse("blog") }, body }));

const briefFor = (app: TestApplication, purpose: string) =>
  app.world.requests.find((request) => request.purpose === purpose);

const measuredRuns = (runs: number, median: number, share: string) =>
  `Runs of steps that ended in this project in the last 7 days: ${runs}. As far as it is known how long they took, their median is ${median} minutes, and ${share}.`;

const LIMITS = { costUsd: TEST_POLICY.budget.runUsd, timeoutMs: RUN_MINUTES * MS_PER_MINUTE };

async function plannedOver(store: WorkStore): Promise<TestApplication> {
  const app = testApplication({ store, policy, clock: handClock(NOW) });
  await open(app, stream);
  await runUntilIdle(app);
  expect((await statusOf(app, stream)).status).toBe("merged");
  return app;
}

async function plannedAgainOver(store: WorkStore, lastRunMinutes: number): Promise<TestApplication> {
  const app = testApplication({ store, policy, clock: handClock(NOW) });
  app.world.usage = { ...app.world.usage, ...minutes(lastRunMinutes) };
  let runs = 0;
  app.world.onRun = () =>
    ++runs === 1 ? { kind: "failed", why: "it does not build" } : { kind: "succeeded", summary: "done" };
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  expect((await statusOf(app, stream)).status).toBe("merged");
  return app;
}

describe("the brief of the first plan", () => {
  it("carries the limit of the policy and what the runs of the project took in the last days, after how to plan", async () => {
    const app = await plannedOver(
      await storeWith(...EARLIER_RUNS, RUN_BEFORE_THE_WINDOW, RUN_OF_ANOTHER_PROJECT),
    );

    const asked = briefFor(app, "plan");
    const told = toldOfOneRun("45 minutes", measuredRuns(3, 20, "33% passed the time limit (1 of 3)"));
    expect(asked?.brief.opening).toContain(`not the other steps of the plan.\n\n${told}\n\nboros makes`);
    expect(asked?.brief.opening.split("Use as few steps as the work has.")[1]).toContain(told);
    expect(asked?.limits).toEqual(LIMITS);
  });

  it("carries the limit alone when no run of the project ended in the last days", async () => {
    const app = await plannedOver(await storeWith(RUN_BEFORE_THE_WINDOW, RUN_OF_ANOTHER_PROJECT));

    expect(briefFor(app, "plan")?.brief.opening).toContain(
      `not the other steps of the plan.\n\n${toldOfOneRun("45 minutes")}\n\nboros makes`,
    );
  });

  it("leaves out a stream whose log cannot be read, with the runs before the event that stops the reading", async () => {
    const store = await storeWith(...EARLIER_RUNS);
    await spoil(store, StreamIdSchema.parse("long"));
    const app = await plannedOver(store);

    expect(briefFor(app, "plan")?.brief.opening).toContain(
      `\n\n${toldOfOneRun("45 minutes", measuredRuns(2, 15, "0% passed the time limit (0 of 2)"))}\n\n`,
    );
  });

  it("counts the runs of a stream whose log was read whole, though its events make no sense together", async () => {
    const [, , ended] = streamWhoseRunEnded("odd", NOW - MS_PER_DAY, endOfRun("RunSucceeded", minutes(12)));
    if (!ended) throw new Error("The stream has no run that ended.");
    const app = await plannedOver(await storeWith([ended]));

    expect(briefFor(app, "plan")?.brief.opening).toContain(
      measuredRuns(1, 12, "0% passed the time limit (0 of 1)"),
    );
  });
});

describe("the brief of a new plan", () => {
  it("carries the limit of the policy and what the runs of the project took, with the run that just failed", async () => {
    const store = await storeWith(...EARLIER_RUNS, RUN_BEFORE_THE_WINDOW, RUN_OF_ANOTHER_PROJECT);
    const app = await plannedAgainOver(store, 30);

    const asked = briefFor(app, "replan");
    const told = toldOfOneRun("45 minutes", measuredRuns(4, 25, "25% passed the time limit (1 of 4)"));
    expect(asked?.brief.opening).toContain(
      `Use as few steps as the work has.\n\n${told}\n\nboros makes the branch`,
    );
    expect(asked?.limits).toEqual(LIMITS);
  });

  it("carries the limit alone when the duration of no run of the project is known", async () => {
    const app = await plannedAgainOver(await storeWith(RUN_BEFORE_THE_WINDOW, RUN_OF_ANOTHER_PROJECT), 0);

    expect(briefFor(app, "replan")?.brief.opening).toContain(`\n\n${toldOfOneRun("45 minutes")}\n\n`);
  });
});

function countReadingsThatRecordNothing(store: WorkStore): { store: WorkStore; readings: () => number } {
  let readings = 0;
  return {
    readings: () => readings,
    store: {
      close: () => store.close(),
      transaction: (work) =>
        store.transaction(async (tx) => {
          let readHere = 0;
          let records = false;
          const value = await work({
            ...tx,
            streamsOf: (origin) => {
              readHere += 1;
              return tx.streamsOf(origin);
            },
            append: (events) => {
              records = true;
              return tx.append(events);
            },
          });
          if (!records) readings += readHere;
          return value;
        }),
    },
  };
}

const CALLS_AFTER_THE_PLANNER = 2;
const CALL_OF_THE_PLANNER = CALLS_OF_A_PLANNING - CALLS_AFTER_THE_PLANNER;

describe("the reading of how long runs took, on the path of a planning", () => {
  it("is made once for a planning", async () => {
    const { store, readings } = countReadingsThatRecordNothing(new MemoryStore());
    await plannedOver(store);
    expect(readings()).toBe(1);
  });

  it.each([
    { moment: "before", again: 1 },
    { moment: "after", again: 0 },
  ] as const)(
    "is made $again times by the process that follows one that died $moment the planner was asked",
    async ({ moment, again }) => {
      const parts = { world: new FakeWorld(), policy, clock: handClock(NOW) };
      const store = new MemoryStore();
      const first = countReadingsThatRecordNothing(store);
      const dying = mortal(testApplication({ ...parts, store: first.store, ids: sequentialIds("first") }), {
        atCall: CALL_OF_THE_PLANNER,
        moment,
      });
      await open(dying.app, stream);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();
      expect(first.readings()).toBe(1);

      const next = countReadingsThatRecordNothing(store);
      const survivor = testApplication({ ...parts, store: next.store, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect(next.readings()).toBe(again);
      expect((await statusOf(survivor, stream)).status).toBe("merged");
      expect(parts.world.requests.filter(({ purpose }) => purpose === "plan")).toHaveLength(1);
    },
  );
});
