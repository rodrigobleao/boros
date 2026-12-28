import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { CALLS_OF_A_RUN } from "../../testing/calls.ts";
import { FakeChecks } from "../../testing/checks.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { mortal } from "../../testing/deaths.ts";
import { FakeWorld, TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { oneStep, plan, statusOf, stream } from "../../testing/requests.ts";

/** A project whose gates run in a container and whose checks run at its remote: a round reads all it can. */
const project = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  container: { image: "shop-checks:3" },
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop", everyStep: true },
});

const CANDIDATE_TAKEN_AND_COPIED = 2;
const CALL_THAT_RUNS_THE_GATES_IN_A_CONTAINER = CALLS_OF_A_RUN + CANDIDATE_TAKEN_AND_COPIED + 1;

/** A refusal counts at once, so that each round of gates follows a run. */
const believedAtOnce = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 0 } });

describe("a round of gates", () => {
  it("reads one candidate, taken under the id of its effect: the patch, the copy and the commit that is judged are of it", async () => {
    const checks = new FakeChecks();
    const app = testApplication({ project, checks });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    const [taken, ...others] = app.world.candidates.taken;
    const [round] = app.world.rounds;
    expect(others).toEqual([]);
    expect(taken?.round).toBe(round?.ref.id);
    expect(round?.patch).toBe(taken?.patch);
    expect(app.world.candidates.exported).toEqual([taken?.commit]);
    expect(app.world.candidates.offered).toEqual([taken?.commit]);
    const trunkReadAfterEntry = app.world.trunk;
    expect(checks.judged).toEqual([taken?.commit, trunkReadAfterEntry]);
  });

  it("takes no candidate of a step whose files still hold conflict marks: it is refused before that", async () => {
    const app = testApplication({ project });
    app.world.onMarksLeft = () => [{ path: "prices.txt", line: 1, text: "<<<<<<< HEAD" }];
    app.world.onRun = () => {
      // The agent settles the files in its second run.
      if (app.world.requests.length > 1) app.world.onMarksLeft = () => [];
      return { kind: "succeeded", summary: "done" };
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.candidates.taken).toHaveLength(1);
    expect(app.world.candidates.taken[0]?.patch).toBe("memory://stream-1/patch-after-2-runs");
  });

  it("takes a new candidate when it follows another run, and reads that one", async () => {
    const checks = new FakeChecks();
    const app = testApplication({ project, checks, policy: believedAtOnce });
    app.world.onGates = () =>
      app.world.rounds.length === 1
        ? { kind: "failed", gate: "tests", detail: "1 failed" }
        : { kind: "passed" };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const [first, second] = app.world.candidates.taken;
    expect(app.world.candidates.taken).toHaveLength(2);
    expect(second?.commit).not.toBe(first?.commit);
    expect(app.world.rounds.map((round) => round.ref.id)).toEqual([first?.round, second?.round]);
    expect(app.world.candidates.exported).toEqual([first?.commit, second?.commit]);
    // Only the round that passed on this machine went to the remote.
    expect(app.world.candidates.offered).toEqual([second?.commit]);
    expect(checks.judged).toEqual([second?.commit, app.world.trunk]);
  });

  it("reads the same candidate when a boros that died after the gates ran asks it again", async () => {
    const store = new MemoryStore();
    const world = new FakeWorld();
    const checks = new FakeChecks();
    const first = testApplication({ store, world, project, checks });
    const dying = mortal(first, { atCall: CALL_THAT_RUNS_THE_GATES_IN_A_CONTAINER, moment: "after" });
    await plan(dying.app, stream, oneStep);
    await Promise.race([runUntilIdle(dying.app), dying.died]);
    await dying.atRest();
    expect(world.rounds).toHaveLength(1);
    expect(checks.judged).toEqual([]);

    const survivor = testApplication({ store, world, project, checks, ids: sequentialIds("second") });
    await runUntilIdle(survivor);

    expect((await statusOf(survivor, stream)).status).toBe("merged");
    const [taken] = world.candidates.taken;
    expect(world.candidates.taken).toHaveLength(1);
    expect(world.rounds.map((round) => round.patch)).toEqual([taken?.patch, taken?.patch]);
    expect(world.candidates.exported).toEqual([taken?.commit, taken?.commit]);
    expect(checks.judged).toEqual([taken?.commit, world.trunk]);
  });
});
