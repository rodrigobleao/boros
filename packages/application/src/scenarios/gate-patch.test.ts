import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { PATCH_VARIABLE } from "../gates/gate-runner.ts";
import { ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "../testing/fakes.ts";
import { oneStep, plan, statusOf, stream } from "../testing/requests.ts";

/** A refusal counts at once, so that each round of gates follows a run. */
const believedAtOnce = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 0 } });

const withSetup = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup: [{ name: "install", command: ["pnpm", "install"] }],
});
const contained = ProjectConfigSchema.parse({
  ...withSetup,
  container: { image: "shop-checks:3" },
  environment: { STORE_DIR: "/opt/store" },
});

describe("what a stream changes, told to its gates", () => {
  it("is taken again before every round, so that each round is told of the work as it is then", async () => {
    const app = testApplication({ policy: believedAtOnce });
    app.world.onGates = () =>
      app.world.rounds.length === 1
        ? { kind: "failed", gate: "tests", detail: "1 failed" }
        : { kind: "passed" };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.rounds.map((round) => round.patch)).toEqual([
      "memory://stream-1/patch-after-1-runs",
      "memory://stream-1/patch-after-2-runs",
    ]);
  });

  it("is told to the gates that run in a container as well, with the variables of the project", async () => {
    const app = testApplication({ project: contained });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const gates = app.world.rounds.filter((round) => round.inContainer);
    expect(gates.map((round) => round.patch)).toEqual(["memory://stream-1/patch-after-1-runs"]);
    expect(gates.map((round) => round.environment)).toEqual([{ STORE_DIR: "/opt/store" }]);
  });

  it("is promised to the commands of every project under one name", () => {
    expect(PATCH_VARIABLE).toBe("BOROS_PATCH");
  });

  it("is not told to the commands that only make the workspace ready before a run", async () => {
    const app = testApplication({ project: withSetup });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const [setup, gates] = app.world.rounds;
    expect(setup?.ref.id.endsWith("-setup")).toBe(true);
    expect(setup).not.toHaveProperty("patch");
    expect(gates?.patch).toBe("memory://stream-1/patch-after-1-runs");
  });
});
