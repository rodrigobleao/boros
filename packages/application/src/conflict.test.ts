import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { MarkLeft } from "./ports.ts";
import { runUntilIdle } from "./run.ts";
import { sequentialIds } from "./testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "./testing/deaths.ts";
import { FakeWorld, TEST_POLICY, type TestApplication, testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "./testing/requests.ts";

/** A stream whose first try at the trunk finds that other work changed the same lines first. */
async function clashingOnce(policy = TEST_POLICY) {
  const app = testApplication({ policy });
  clashOnce(app.world);
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return app;
}

function clashOnce(world: FakeWorld): void {
  let offered = 0;
  world.onIntegrate = () => (offered++ === 0 ? { kind: "conflict" } : undefined);
}

describe("a stream that the trunk refused because other work changed the same lines first", () => {
  it("is put on top of the trunk, settled by an agent, checked again and taken in, with nobody asked", async () => {
    const app = await clashingOnce();

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.opened).toEqual(["prepare stream-1", "replant stream-1"]);
    const kinds = (await historyOf(app, stream)).map((event) => event.body.type);
    expect(kinds.filter((kind) => kind === "StepRetryGranted")).toHaveLength(1);
    expect(kinds).not.toContain("StreamParked");
    expect(app.world.rounds).toHaveLength(2);
  });

  it("tells the agent what happened and what to do with the lines that clash", async () => {
    const app = await clashingOnce();
    const [, again] = app.world.requests.filter((request) => request.purpose === "implement");
    const told = `${again?.brief.opening ?? ""}\n${again?.brief.followUp ?? ""}`;

    expect(told).toContain("the trunk took other work that changed the same lines");
    expect(told).toContain("between lines that start with <<<<<<<, ======= and >>>>>>>");
    expect(told).toContain("leave none of those lines behind");
    expect(again?.attempt).toBe(2);
  });

  it("stops and says why when its step has no attempt left", async () => {
    const once = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });
    const app = await clashingOnce(once);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "attempts_exhausted",
      detail: "The stream changes the same lines as a commit that entered the trunk first.",
    });
    expect(app.world.opened).toEqual(["prepare stream-1"]);
  });
});

/** What a replanted file holds when the agent left the marks of the clash in it. */
const LEFT: MarkLeft[] = [
  { path: "src/prices.ts", line: 3, text: "<<<<<<< HEAD" },
  { path: "src/prices.ts", line: 7, text: ">>>>>>> 1a2b3c" },
  { path: "README.md", line: 12, text: "<<<<<<< HEAD" },
];

/** Three tries: the one that clashed, the one that left marks, and the one that settles them. */
const THREE_TRIES = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 3 });

/**
 * The world remembers, as the files of a workspace do, that the stream was replanted and whether
 * the agent settled the marks since: the first run after the replanting leaves them, the next one
 * settles them. Nothing of it is in a process, so a boros that starts again sees the same.
 */
function leavingMarksOnce(world: FakeWorld): void {
  const replanted = () => world.opened.includes(`replant ${stream}`);
  // Asked again, as after a crash, the trunk refuses the same work again, as git does.
  world.onIntegrate = () => (replanted() ? undefined : { kind: "conflict" });
  const settled = () => world.log.some((line) => line.startsWith(`run ${stream} step 0 attempt 3`));
  world.onMarksLeft = () => (replanted() && !settled() ? LEFT : []);
}

async function marksLeftOnce(): Promise<TestApplication> {
  const app = testApplication({ policy: THREE_TRIES });
  leavingMarksOnce(app.world);
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return app;
}

/** The refusals of the gates in the history of the stream, by gate. */
async function refusalsOf(app: TestApplication): Promise<string[]> {
  const history = await historyOf(app, stream);
  return history.flatMap((event) => (event.body.type === "GatesFailed" ? [event.body.gate] : []));
}

describe("a replanted stream whose files still hold the marks of the clash", () => {
  it("is refused at once, with no gate run and none asked again, and enters once they are settled", async () => {
    const app = await marksLeftOnce();

    expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
    expect(await refusalsOf(app)).toEqual(["conflict-marks"]);
    const kinds = (await historyOf(app, stream)).map((event) => event.body.type);
    expect(kinds).not.toContain("GatesAskedAgain");
    expect(kinds.filter((kind) => kind === "StepRetryGranted")).toHaveLength(2);
    // One round before the clash and one after the marks were settled: none for the run that left them.
    expect(app.world.rounds.map((round) => round.patch)).toEqual([
      `memory://${stream}/patch-after-1-runs`,
      `memory://${stream}/patch-after-3-runs`,
    ]);
    expect(app.world.opened).toEqual([`prepare ${stream}`, `replant ${stream}`, `reopen ${stream}`]);
  });

  it("tells the next run which lines of which files hold a mark, and to settle them", async () => {
    const app = await marksLeftOnce();
    const again = app.world.requests.find(
      (request) => request.purpose === "implement" && request.attempt === 3,
    );
    const told = `${again?.brief.opening ?? ""}\n${again?.brief.followUp ?? ""}`;

    expect(told).toContain("conflict-marks");
    expect(told).toContain("src/prices.ts, line 3: <<<<<<< HEAD");
    expect(told).toContain("src/prices.ts, line 7: >>>>>>> 1a2b3c");
    expect(told).toContain("README.md, line 12: <<<<<<< HEAD");
    expect(told).toContain("leave no mark behind");
  });

  it("stops and says why when its step has no attempt left after the marks", async () => {
    const app = testApplication({});
    leavingMarksOnce(app.world);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
    expect(await refusalsOf(app)).toEqual(["conflict-marks"]);
    expect(app.world.rounds).toHaveLength(1);
  });
});

/**
 * The calls to the outside world from the first run to the end. The first run: its workspace, the
 * run, the candidate, the gates, the commit, and the trunk that refuses it. The run after the
 * replanting: the replanting and the run, which the marks refuse with no candidate, no gate and no
 * commit. Then the run that settles them: its workspace, the run, the candidate, the gates, the
 * commit, the trunk and the notice.
 */
const CALLS_TO_THE_END = 15;

describe("the process dying between the replanting and the check of the marks", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const world = new FakeWorld();
    leavingMarksOnce(world);
    const calls = await callsIn(testApplication({ world, policy: THREE_TRIES }), async (app) => {
      await plan(app, stream, oneStep);
      await runUntilIdle(app);
    });
    expect(calls).toBe(CALLS_TO_THE_END);
  });

  it.each(everyDeath(CALLS_TO_THE_END))(
    "at call $atCall, $moment it took effect: the marks are refused once",
    async (death) => {
      const store = new MemoryStore();
      const world = new FakeWorld();
      leavingMarksOnce(world);
      const first = testApplication({ store, world, policy: THREE_TRIES, ids: sequentialIds("first") });
      const dying = mortal(first, death);
      await plan(dying.app, stream, oneStep);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ store, world, policy: THREE_TRIES, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect(await statusOf(survivor, stream)).toEqual({ status: "merged", commit: world.trunk });
      expect(await refusalsOf(survivor)).toEqual(["conflict-marks"]);
      expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
    },
  );
});
