import { EffectIdSchema, EffectSchema, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { PendingEffect } from "../../ports.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { FakeChecks } from "../../testing/checks.ts";
import { handClock } from "../../testing/clocks.ts";
import { benchWithEntryGate } from "../../testing/entry-gates.ts";
import { third } from "../../testing/entry-line.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import type { FakeGate } from "../../testing/gate-rounds.ts";
import { letBatchBeJudged, PROJECT_WITH_UNHELD_GATE_ALONE } from "../../testing/judged-batch.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { IN_COMMANDS, worldWhoseRunsTake } from "../../testing/past-limit.ts";
import { THREE } from "../../testing/put-in-batch.ts";
import { namesOfGatesIn, REHEARSED } from "../../testing/rehearsals.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import { roundsOfWrongChanges, shopWhereMend, wentWhole } from "../../testing/shop-with-short-mend.ts";
import { abortGatesOf, parkByCause, readStopsOf, stopQueueByCause } from "../../testing/stopped-queues.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { carryOutGates } from "../carry-out-gates.ts";

const START_MS = 1_000;
const PACE_MS = 10 * MS_PER_MINUTE;
const LASTED: FakeGate = { kind: "lasted", printed: "still at it" };
const LASTED_IN_SILENCE: FakeGate = { kind: "lasted", printed: "" };
const PASSED: FakeGate = { kind: "passed" };
const SUBJECT = "the note of the last check that ran out of time";

const pendingGates: PendingEffect = {
  id: EffectIdSchema.parse("gates-of-the-step"),
  stream,
  origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
  effect: EffectSchema.parse({ kind: "RunGates", ask: 4, purpose: "step" }),
};
const ROUND = { stream, id: "gates-of-the-step" };

function readLastCheck({ store }: Pick<TestApplication, "store">) {
  return store.transaction((tx) => tx.lastCheckOutOfTime());
}

async function shopWhoseGateEnds(ended: FakeGate, store = new MemoryStore()) {
  const clock = handClock(START_MS);
  const troubles = new RecordedTroubles();
  const app = testApplication({ clock, store, troubles });
  app.world.onGate = () => ended;
  await app.workspaces.prepare(TEST_PROJECT, stream);
  return { app, clock, troubles };
}

async function carryOutWork(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

class StoreThatMayRefuseNotes extends MemoryStore {
  isRefusing = true;

  override transaction: MemoryStore["transaction"] = (work) =>
    super.transaction((tx) =>
      work({
        ...tx,
        noteCheckOutOfTime: (check) => {
          if (this.isRefusing) throw new Error("The disk is full.");
          return tx.noteCheckOutOfTime(check);
        },
      }),
    );
}

describe("a round of this machine whose gate ran out of time", () => {
  it.each(["step", "integration"] as const)(
    "is noted with its instant when it judges for the purpose %s, and is answered as ever",
    async (purpose) => {
      const { app } = await shopWhoseGateEnds(LASTED);
      expect(await carryOutGates(app, TEST_PROJECT, pendingGates, { purpose })).toStrictEqual({
        type: "ReportGates",
        outcome: { kind: "failed", gate: "tests", detail: "still at it\nstopped after 300000 ms" },
      });
      expect(await readLastCheck(app)).toEqual({ round: ROUND, at: START_MS });
    },
  );

  it("is noted when the gate printed nothing, and is answered as one that could not run", async () => {
    const { app } = await shopWhoseGateEnds(LASTED_IN_SILENCE);
    expect(await carryOutGates(app, TEST_PROJECT, pendingGates, { purpose: "step" })).toStrictEqual({
      type: "ReportGates",
      outcome: {
        kind: "could_not_run",
        gate: "tests",
        detail: "stopped after 300000 ms\nIt printed nothing.",
      },
    });
    expect(await readLastCheck(app)).toEqual({ round: ROUND, at: START_MS });
  });

  it("is noted when it is the last one before the trunk", async () => {
    const { app } = benchWithEntryGate([], { clock: handClock(START_MS) });
    const { world } = app;
    let hasLasted = false;
    world.onGate = ({ name }) => {
      if (name !== "sandbox" || hasLasted) return PASSED;
      hasLasted = true;
      return LASTED;
    };
    await carryOutWork(app);

    const round = world.rounds.find((request) => namesOfGatesIn(request).includes("sandbox"));
    expect(round).toBeDefined();
    expect(await readLastCheck(app)).toEqual({ round: round?.ref, at: START_MS });
    const refusal = (await historyOf(app, stream)).find(({ body }) => body.type === "GatesFailed");
    expect(refusal?.body).toMatchObject({ purpose: "entry", detail: "still at it\nstopped after 300000 ms" });
  });

  it("is noted when it judges the last of the streams that enter together", async () => {
    const asked = { project: PROJECT_WITH_UNHELD_GATE_ALONE };
    const shop = await letBatchBeJudged(THREE, asked, { unheld: () => LASTED });
    const { app } = shop;
    const before = app.world.rounds.length;
    await shop.goOn();

    const judged = app.world.rounds.slice(before);
    const round = judged.findLast((request) => namesOfGatesIn(request).includes("sandbox"));
    expect(round?.ref.stream).toBe(third);
    expect(await readLastCheck(app)).toEqual({ round: round?.ref, at: app.clock.now() });
  });

  it("is noted when it is the setup before a run", async () => {
    const project = ProjectConfigSchema.parse({
      ...TEST_PROJECT,
      setup: [{ name: "install", command: ["install"] }],
    });
    const app = testApplication({ project, clock: handClock(START_MS) });
    app.world.onGate = () => LASTED;
    await carryOutWork(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "could_not_run" });
    const [setup, ...others] = app.world.rounds;
    expect(others).toEqual([]);
    expect(setup?.ref.id).toMatch(/-setup$/);
    expect(await readLastCheck(app)).toEqual({ round: setup?.ref, at: START_MS });
  });

  it("is noted when it tries a short mend, which goes the whole way as one that could not be tried", async () => {
    const { app } = shopWhereMend({ ends: LASTED }, { clock: handClock(START_MS) });
    await carryOutWork(app);

    const [tried, ...others] = roundsOfWrongChanges(app);
    expect(others).toEqual([]);
    expect(await readLastCheck(app)).toEqual({ round: tried?.ref, at: START_MS });
    const went = (await historyOf(app, stream)).find(({ body }) => body.type === "MendWent");
    expect(went?.body).toMatchObject({ way: wentWhole("could_not_be_tried") });
  });

  it("is noted when it is the rehearsal of a stopped queue, which goes on standing", async () => {
    const clock = handClock(START_MS);
    const app = testApplication({ project: REHEARSED, clock });
    await parkByCause(app, [stream]);
    await stopQueueByCause(app);
    abortGatesOf(app, () => false);
    expect(await readLastCheck(app)).toBeUndefined();
    const before = app.world.rounds.length;
    app.world.onGate = () => LASTED;
    clock.advance(PACE_MS);
    await runUntilIdle(app);

    const [rehearsal] = app.world.rounds.slice(before);
    expect(rehearsal?.ref.stream).toMatch(/^rehearsal-/);
    expect(await readLastCheck(app)).toEqual({ round: rehearsal?.ref, at: START_MS + PACE_MS });
    expect(await readStopsOf(app)).toMatchObject([{ lastRehearsalNotPassedAt: START_MS + PACE_MS }]);
  });

  it("keeps its first instant when it is found again, since it is the same round", async () => {
    const { app, clock } = await shopWhoseGateEnds(LASTED);
    const first = await carryOutGates(app, TEST_PROJECT, pendingGates, { purpose: "step" });
    clock.advance(PACE_MS);
    expect(await carryOutGates(app, TEST_PROJECT, pendingGates, { purpose: "step" })).toEqual(first);
    expect(await readLastCheck(app)).toEqual({ round: ROUND, at: START_MS });
  });

  it("is answered as ever when the note cannot be written, which is a trouble until one is written", async () => {
    const store = new StoreThatMayRefuseNotes();
    const { app, troubles } = await shopWhoseGateEnds(LASTED, store);
    const answer = await carryOutGates(app, TEST_PROJECT, pendingGates, { purpose: "step" });
    expect(answer).toMatchObject({ outcome: { kind: "failed", gate: "tests" } });
    expect(await readLastCheck(app)).toBeUndefined();
    expect(troubles.lastToldOf(SUBJECT)).toEqual([
      "The round gates-of-the-step of the stream stream-1 ran out of time. What came of it could not be recorded. The disk is full.",
    ]);

    store.isRefusing = false;
    expect(await carryOutGates(app, TEST_PROJECT, pendingGates, { purpose: "step" })).toEqual(answer);
    expect(await readLastCheck(app)).toEqual({ round: ROUND, at: START_MS });
    expect(troubles.lastToldOf(SUBJECT)).toEqual([]);
    expect(troubles.kindOfEachSubject.get(SUBJECT)).toBe("lasting");
  });
});

describe("what says nothing of how this machine is", () => {
  it.each<{ how: string; ended: FakeGate }>([
    { how: "passed", ended: PASSED },
    { how: "refused the work", ended: { kind: "refused", printed: "stopped after 300000 ms" } },
    { how: "was ended by a signal", ended: { kind: "ended_by_signal", exitCode: 137, printed: "" } },
  ])("is not noted: a gate that $how", async ({ ended }) => {
    const { app, troubles } = await shopWhoseGateEnds(ended);
    await carryOutGates(app, TEST_PROJECT, pendingGates, { purpose: "step" });
    expect(await readLastCheck(app)).toBeUndefined();
    expect(troubles.lastToldOf(SUBJECT)).toBeUndefined();
  });

  it("is not noted: a check at the remote that did not end in its time", async () => {
    const checks = new FakeChecks();
    checks.onChecks = () => ({ kind: "failed", gate: "verify", detail: "stopped after 300000 ms" });
    const project = ProjectConfigSchema.parse({
      ...TEST_PROJECT,
      remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
      checks: { repository: "acme/shop", everyStep: true },
    });
    const app = testApplication({ project, checks });
    await carryOutWork(app);

    expect((await historyOf(app, stream)).map(({ body }) => body.type)).toContain("GatesFailed");
    expect(await readLastCheck(app)).toBeUndefined();
  });

  it("is not noted: a run of an agent that passed its time limit", async () => {
    const app = testApplication({ world: worldWhoseRunsTake(IN_COMMANDS) });
    await carryOutWork(app);
    expect((await historyOf(app, stream)).map(({ body }) => body.type)).toContain("RunPastLimit");
    expect(await readLastCheck(app)).toBeUndefined();
  });
});

describe("a stream whose gate ran out of time once", () => {
  it.each([LASTED, LASTED_IN_SILENCE])("has the log that it has when nothing is noted: %o", async (ended) => {
    const bodiesOver = async (store: MemoryStore) => {
      const policy = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 1 } });
      const app = testApplication({ store, policy, clock: handClock(START_MS) });
      let hasLasted = false;
      app.world.onGate = () => {
        if (hasLasted) return PASSED;
        hasLasted = true;
        return ended;
      };
      await carryOutWork(app);
      return (await historyOf(app, stream)).map(({ body }) => body);
    };
    const noted = await bodiesOver(new MemoryStore());
    expect(noted).toStrictEqual(await bodiesOver(new StoreThatMayRefuseNotes()));
    const kind = ended === LASTED ? "GatesAskedAgain" : "GatesCouldNotRun";
    expect(noted.filter(({ type }) => type === kind)).toHaveLength(1);
  });
});
