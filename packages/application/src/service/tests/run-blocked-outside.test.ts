import { addUsage, InstantSchema, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { RunRequest } from "../../agent/run-contract.ts";
import { evidenceOf } from "../../improve/evidence.ts";
import { summaryOf } from "../../reports/summary.ts";
import { CALLS_OF_A_RUN } from "../../testing/calls.ts";
import { handClock, sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import type { FakeEnding } from "../../testing/endings.ts";
import {
  FakeWorld,
  TEST_POLICY,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../../testing/requests.ts";
import { nextWake, runUntilIdle } from "../run.ts";

const WHY = "Every program ends with exit code 134 before it prints anything, also `node --version`.";
const OUTSIDE: FakeEnding = { kind: "answered", answer: { status: "outside", summary: WHY } };
const BLOCKED: FakeEnding = {
  kind: "answered",
  answer: { status: "blocked", summary: "The two files contradict each other." },
};
const DONE: FakeEnding = { kind: "succeeded", summary: "done" };
const PARKED_FOR_IT = { status: "parked", reason: "blocked_outside", detail: WHY };
const NOTES = "src/notes.ts";
const LONG_WAIT_MS = 1_000 * MS_PER_MINUTE;

const everyRung = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  replan: { times: 1 },
  routes: {
    ...TEST_POLICY.routes,
    diagnose: { runtime: "other-family", model: "reader" },
    rescue: { runtime: "other-family", model: "strongest" },
  },
});

function worldWhoseRunsEnd(...endings: readonly FakeEnding[]): FakeWorld {
  const world = new FakeWorld();
  const left = [...endings];
  world.onRun = ({ workspace }: RunRequest) => {
    const notes = world.memory.read(workspace.path, NOTES) ?? "";
    world.memory.write(workspace.path, NOTES, `${notes}a run was here\n`);
    return left.shift() ?? DONE;
  };
  return world;
}

async function streamWhoseRunsEnd(...endings: readonly FakeEnding[]) {
  const clock = handClock();
  const app = testApplication({ clock, policy: everyRung, world: worldWhoseRunsEnd(...endings) });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return { app, clock };
}

async function typesOf(app: TestApplication): Promise<string[]> {
  return (await historyOf(app, stream)).map(({ body }) => body.type);
}

async function consumedBy(app: TestApplication) {
  const everything = [InstantSchema.parse(0), InstantSchema.parse(app.clock.now() + 1)] as const;
  return summaryOf([await historyOf(app, stream)], ...everything).consumed;
}

describe("a stream whose run answers that what stops it is outside its folder", () => {
  it("has that run as its only session, and is parked with its words, with every rung of the policy left", async () => {
    const { app } = await streamWhoseRunsEnd(OUTSIDE);
    expect(app.world.requests.map(({ purpose }) => purpose)).toEqual(["implement"]);
    expect(await statusOf(app, stream)).toMatchObject({
      ...PARKED_FOR_IT,
      at: { status: "ready", step: 0, attempt: 1, spentMicroUsd: 0, rescued: false, diagnosis: undefined },
    });
    expect(await typesOf(app)).toEqual(["StreamPlanned", "RunStarted", "RunBlockedOutside", "StreamParked"]);
    expect((await historyOf(app, stream))[2]?.body).toEqual({
      type: "RunBlockedOutside",
      step: 0,
      attempt: 1,
      usage: app.world.usage,
      session: `session-of-${app.world.requests[0]?.run.id}`,
      base: app.world.trunk,
      why: WHY,
    });
    expect(app.world.notices).toMatchObject([
      { reason: "blocked_outside", sessions: 1, usage: app.world.usage },
    ]);
  });

  it("goes on, once taken up, in the same folder and the same session at the same attempt, to the trunk", async () => {
    const { app } = await streamWhoseRunsEnd(OUTSIDE);
    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.opened).toEqual([`prepare ${stream}`, `reopen ${stream}`]);
    const [first, second, ...others] = app.world.requests;
    expect(others).toEqual([]);
    expect(second).toMatchObject({
      purpose: "implement",
      step: 0,
      attempt: 1,
      workspace: first?.workspace,
      session: `session-of-${first?.run.id}`,
    });
    expect(app.world.memory.trunkFile(NOTES)).toBe("a run was here\na run was here\n");
  });

  it("tells the run that goes on what stopped the one before, and not that it was cut short", async () => {
    const { app } = await streamWhoseRunsEnd(OUTSIDE);
    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    const brief = app.world.requests[1]?.brief;
    expect(brief?.followUp).toContain(`You said that what stopped you is outside this folder: ${WHY}\n`);
    expect(brief?.opening).toContain(
      `An earlier run of this step said that what stopped it is outside this folder: ${WHY}\n`,
    );
    expect(`${brief?.opening}${brief?.followUp}`).not.toContain("cut short");
  });

  it("goes on from what it had settled, and is not put on top of the trunk again, when it answered a clash", async () => {
    const world = worldWhoseRunsEnd(DONE, OUTSIDE);
    let offered = 0;
    world.onIntegrate = () => (offered++ === 0 ? { kind: "conflict" } : undefined);
    const app = testApplication({ world });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject(PARKED_FOR_IT);
    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(world.opened).toEqual([`prepare ${stream}`, `replant ${stream}`, `reopen ${stream}`]);
  });

  it("still has what that run consumed in the summary, parked and in the trunk", async () => {
    const { app } = await streamWhoseRunsEnd(OUTSIDE);
    const { usage } = app.world;
    expect(await consumedBy(app)).toEqual({ usage, sessions: 1 });
    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect(await consumedBy(app)).toEqual({ usage: addUsage(usage, usage), sessions: 2 });
  });

  it("is not taken up by boros, however long it waits", async () => {
    const { app, clock } = await streamWhoseRunsEnd(OUTSIDE);
    expect(await nextWake(app)).toBeUndefined();
    clock.advance(LONG_WAIT_MS);
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject(PARKED_FOR_IT);
    expect(await typesOf(app)).not.toContain("StreamResumed");
    expect(app.world.requests).toHaveLength(1);
  });

  it("goes on from the work of the rescue, and not from a clean folder, when the rescue is the one that answered it", async () => {
    const { app } = await streamWhoseRunsEnd(BLOCKED, OUTSIDE);
    expect(await statusOf(app, stream)).toMatchObject({ ...PARKED_FOR_IT, at: { rescued: true } });
    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    const runs = app.world.requests.filter(({ purpose }) => purpose === "implement");
    expect(runs.map(({ route }) => route.model)).toEqual([undefined, "strongest", "strongest"]);
    expect(runs[2]?.session).toBe(`session-of-${runs[1]?.run.id}`);
    expect(app.world.opened.slice(-2)).toEqual([`prepare ${stream}`, `reopen ${stream}`]);
    expect(app.world.memory.trunkFile(NOTES)).toBe("a run was here\na run was here\n");
  });

  it("has its words cut with a mark when they are longer than an event may hold", async () => {
    const answer = { status: "outside", summary: "y".repeat(900) };
    const { app } = await streamWhoseRunsEnd({ kind: "answered", answer });
    expect(await statusOf(app, stream)).toMatchObject({ detail: `${"y".repeat(494)} [cut]` });
  });
});

describe("a stream whose run answers that it is blocked", () => {
  it("still gets its retry", async () => {
    const app = testApplication({ world: worldWhoseRunsEnd(BLOCKED) });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect((await typesOf(app)).slice(1, 5)).toEqual([
      "RunStarted",
      "RunFailed",
      "StepRetryGranted",
      "RunStarted",
    ]);
    expect(app.world.requests.map(({ attempt }) => attempt)).toEqual([1, 2]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("what boros measured of a run that something outside its folder stopped", () => {
  it("tells it once, by the park of its stream, and not as a run that ended without its work", async () => {
    const { app } = await streamWhoseRunsEnd(OUTSIDE);
    const { facts, signals } = evidenceOf(TEST_PROJECT.id, [await historyOf(app, stream)], app.clock.now());
    expect(facts.filter((fact) => fact.includes("exit code 134"))).toEqual([
      `parked: ${stream}, blocked_outside » 1 time. The last time: ${WHY}`,
    ]);
    expect(signals).toBe(1);
  });
});

const NOTICE_SENT = 1;
const CALLS_UP_TO_THE_PARK = CALLS_OF_A_RUN + NOTICE_SENT;

describe("the process dying while a run answers that what stops it is outside its folder", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const app = testApplication({ policy: everyRung, world: worldWhoseRunsEnd(OUTSIDE) });
    await plan(app, stream, oneStep);
    expect(await callsIn(app, runUntilIdle)).toBe(CALLS_UP_TO_THE_PARK);
  });

  it.each(everyDeath(CALLS_UP_TO_THE_PARK))(
    "at call $atCall, $moment it took effect: a new process parks the stream for it once, and pays for no other session",
    async (death) => {
      const world = worldWhoseRunsEnd(OUTSIDE);
      const parts = { store: new MemoryStore(), world, policy: everyRung };
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await plan(dying.app, stream, oneStep);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);
      expect(await statusOf(survivor, stream)).toMatchObject(PARKED_FOR_IT);
      expect(await typesOf(survivor)).toEqual([
        "StreamPlanned",
        "RunStarted",
        "RunBlockedOutside",
        "StreamParked",
      ]);
      expect(world.requests).toHaveLength(1);
    },
  );
});
