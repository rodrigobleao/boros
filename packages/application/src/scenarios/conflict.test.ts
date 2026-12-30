import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { MarkLeft } from "../ports.ts";
import { ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_RUN, CALLS_OF_A_STEP } from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import {
  FakeWorld,
  TEST_POLICY,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";
import { commitsAssessedIn } from "../testing/settled-clash.ts";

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

  it.each([
    { written: "plain", lock: "pnpm-lock.yaml" },
    { written: "marked as to come", lock: { path: "pnpm-lock.yaml", toCome: true } },
  ])(
    "tells the agent which files that a program makes, $written, were taken from the trunk, and the command that makes them",
    async ({ lock }) => {
      const project = ProjectConfigSchema.parse({
        ...TEST_PROJECT,
        setup: [{ name: "install", command: ["pnpm", "install"] }],
        generated: [lock],
      });
      const app = testApplication({ project });
      clashOnce(app.world);
      await plan(app, stream, oneStep);
      await runUntilIdle(app);
      const [, again] = app.world.requests.filter((request) => request.purpose === "implement");
      const told = `${again?.brief.opening ?? ""}\n${again?.brief.followUp ?? ""}`;

      expect(told).toContain("These files are made by a program: `pnpm-lock.yaml`.");
      expect(told).toContain("one of these:\n- install: `pnpm install`");
    },
  );

  it("stops with the sentence of its analyst when its step has no attempt left and that says stop", async () => {
    const once = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });
    const app = await clashingOnce(once);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "attempts_exhausted",
      detail: "No try of the step passed.",
    });
    expect(app.world.requests.map(({ purpose }) => purpose)).toEqual(["implement", "analyze"]);
    expect(app.world.opened).toEqual(["prepare stream-1"]);
  });
});

const withReviewer = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: { runtime: "other-family", model: "reader" } },
});

const finding = {
  path: "src/model.ts",
  line: 12,
  problem: "The price is rounded before the discount is applied.",
  evidence: "priceOf(10.05, 0.5) gives 5.03 and the test expects 5.02.",
};

describe("a reviewed change that the trunk refused after a review approved it", () => {
  it("is read again for what settling the clash changed from the approved commit, and is not told the settled findings", async () => {
    const app = testApplication({ policy: withReviewer });
    // A change to what the project depends on, which the usual policy sends to a review.
    app.world.onChange = () => ({ paths: ["src/model.ts", "package.json"], lines: 12 });
    let reviews = 0;
    app.world.onReview = () =>
      ++reviews === 1 ? { verdict: "reject", findings: [finding] } : { verdict: "approve", findings: [] };
    clashOnce(app.world);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const read = app.world.requests.filter((request) => request.purpose === "review");
    expect(read).toHaveLength(3);
    const [, afterRejection, afterClash] = read.map((request) => request.brief.opening);
    const [rejected, approved] = await commitsAssessedIn(app);
    expect(afterRejection).toContain("The earlier review found these problems:\n1. src/model.ts:12");
    expect(afterClash).toContain(`A review approved it, as the commit ${approved}.`);
    expect(afterClash).not.toContain(rejected);
    expect(afterClash).toMatch(
      /File src\/stream-1\.ts\nOnly in the approved change:\n(\+.+ wrote the line \d\n){10}Only in the change as it is now:\n(\+.+ wrote the line \d\n){10}See/,
    );
    expect(afterClash).not.toContain("The earlier review found these problems");
    expect(afterClash).not.toContain(finding.problem);
    expect((await statusOf(app, stream)).status).toBe("merged");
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

const CALLS_UNTIL_THE_TRUNK_REFUSES = CALLS_OF_A_STEP + 1;
const CALLS_TO_THE_END =
  CALLS_UNTIL_THE_TRUNK_REFUSES + CALLS_OF_A_RUN + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;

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

      expect(await statusOf(survivor, stream)).toEqual({
        status: "merged",
        commit: world.trunk,
        trunk: { kind: "asked", reading: 1 },
      });
      expect(await refusalsOf(survivor)).toEqual(["conflict-marks"]);
      expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
    },
  );
});
