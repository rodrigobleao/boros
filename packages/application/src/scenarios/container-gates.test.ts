import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { handClock } from "../testing/clocks.ts";
import { TEST_PROJECT, testApplication } from "../testing/fakes.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { oneStep, plan, statusOf, stream } from "../testing/requests.ts";

const container = { image: "shop-checks:3", user: "node", prepare: [["pnpm", "install", "--offline"]] };
const contained = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup: [{ name: "install", command: ["pnpm", "install"] }],
  container,
});

describe("a project whose gates run in a container", () => {
  it("has them run on the files that sealing would commit, in its container, and not in the workspace", async () => {
    const app = testApplication({ project: contained });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const gates = app.world.rounds.filter((round) => !round.ref.id.endsWith("-setup"));
    expect(gates).toHaveLength(1);
    expect(gates[0]?.inContainer).toEqual({
      container: { ...container, prepare: [["pnpm", "install", "--offline"]] },
      tree: "memory://stream-1/tree",
    });
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("takes the files right before the gates, after the run that wrote them", async () => {
    const app = testApplication({ project: contained });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(app.world.opened).toEqual(["prepare stream-1", "export stream-1"]);
    const order = app.world.log.filter((line) => !line.startsWith("commit") && !line.startsWith("merge"));
    expect(order).toEqual(["gates stream-1", "run stream-1 step 0 attempt 1", "gates stream-1"]);
  });

  it("keeps the setup of the workspace for the agent, and out of what the gates run", async () => {
    const app = testApplication({ project: contained });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const [setup, gates] = app.world.rounds;
    // Before the run: the workspace is made ready on the machine, where the agent works.
    expect(setup?.ref.id.endsWith("-setup")).toBe(true);
    expect(setup?.gates.map((gate) => gate.name)).toEqual(["install"]);
    expect(setup).not.toHaveProperty("inContainer");
    // The gates: only the checks. The container makes its own copy ready.
    expect(gates?.gates.map((gate) => gate.name)).toEqual(["tests"]);
  });

  it("is parked, saying why, when the container cannot be run: that is no failing check", async () => {
    const clock = handClock();
    const app = testApplication({ clock, project: contained });
    app.world.onGates = (request) => {
      if (request.inContainer) throw new Error("The image shop-checks:3 is not on this machine.");
      return { kind: "passed" };
    };
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);

    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "effect_failed",
      detail: "The image shop-checks:3 is not on this machine.",
      at: { status: "verifying", attempt: 1 },
    });
  });
});

describe("a project that names no container", () => {
  it("has its gates run in the workspace, with the setup first, as before", async () => {
    const withSetup = ProjectConfigSchema.parse({
      ...TEST_PROJECT,
      setup: [{ name: "install", command: ["pnpm", "install"] }],
    });
    const app = testApplication({ project: withSetup });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const gates = app.world.rounds.at(-1);
    expect(gates?.gates.map((gate) => gate.name)).toEqual(["install", "tests"]);
    expect(gates).not.toHaveProperty("inContainer");
    expect(app.world.opened).toEqual(["prepare stream-1"]);
  });
});

describe("the container of a project, as its file says it", () => {
  it("needs an image, takes one that is named by its content, and refuses a name that starts as an option", () => {
    const pinned =
      "registry.example/shop/checks:3@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028";
    expect(ProjectConfigSchema.parse({ ...TEST_PROJECT, container: { image: pinned } }).container).toEqual({
      image: pinned,
      prepare: [],
    });
    for (const image of ["", "--privileged", "-v/:/host", "shop checks"]) {
      expect(ProjectConfigSchema.safeParse({ ...TEST_PROJECT, container: { image } }).success).toBe(false);
    }
    expect(ProjectConfigSchema.safeParse({ ...TEST_PROJECT, container: {} }).success).toBe(false);
  });

  it("refuses a user that is not one, limits out of reason, and a key it does not know", () => {
    const withIt = (more: object) =>
      ProjectConfigSchema.safeParse({ ...TEST_PROJECT, container: { image: "tools:1", ...more } }).success;
    expect(withIt({ user: "node" })).toBe(true);
    expect(withIt({ user: "1000:1000" })).toBe(true);
    expect(withIt({ user: "--privileged" })).toBe(false);
    expect(withIt({ user: "a b" })).toBe(false);
    expect(withIt({ memoryMb: 2_048, cpus: 2 })).toBe(true);
    expect(withIt({ memoryMb: 1 })).toBe(false);
    expect(withIt({ cpus: 0 })).toBe(false);
    expect(withIt({ network: "host" })).toBe(false);
    expect(withIt({ prepare: [[]] })).toBe(false);
  });
});
