import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "./project.ts";
import { runUntilIdle } from "./run.ts";
import { FakeChecks } from "./testing/checks.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "./testing/requests.ts";

const remote = { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] };
const checked = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote,
  checks: { repository: "acme/shop", certain: ["mutation"] },
});
const patient = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 2 } });

/** Works on one request of a project, with the checks at its remote answering as a test says. */
async function delivered(project = checked, checks = new FakeChecks(), policy = TEST_POLICY) {
  const app = testApplication({ project, checks, policy });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const kinds = (await historyOf(app, stream)).map((event) => event.body.type);
  return { app, checks, kinds };
}

describe("the checks of a project that run where its remote is", () => {
  it("are not asked for a project that names none: nothing is taken to any remote", async () => {
    const { app, checks } = await delivered(TEST_PROJECT);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(checks.judged).toEqual([]);
    expect(app.world.log.filter((line) => line.startsWith("offer"))).toEqual([]);
  });

  it("judge the work after the gates of this machine passed, on the commit that was taken there", async () => {
    const { app, checks } = await delivered();
    expect((await statusOf(app, stream)).status).toBe("merged");
    const order = app.world.log.filter((line) => /^(gates|offer)/.test(line));
    expect(order).toEqual(["gates stream-1", "offer stream-1"]);
    expect(checks.judged).toHaveLength(1);
    expect(checks.judged[0]).toMatch(/^[0-9a-f]{40}$/);
  });

  it("are not asked when a gate of this machine refuses the work: nothing is taken to the remote", async () => {
    const checks = new FakeChecks();
    const app = testApplication({ project: checked, checks });
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "1 failed" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(checks.judged).toEqual([]);
    expect(app.world.log.filter((line) => line.startsWith("offer"))).toEqual([]);
  });

  it("send the work back to the agent when one refuses it, with its name and what it said", async () => {
    const checks = new FakeChecks();
    checks.onChecks = () =>
      checks.judged.length === 1
        ? { kind: "failed", gate: "verify", detail: "2 tests failed" }
        : { kind: "passed" };
    const { app, kinds } = await delivered(
      checked,
      checks,
      PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 0 } }),
    );

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(kinds.filter((kind) => kind === "GatesFailed")).toHaveLength(1);
    const [, again] = app.world.requests.filter((request) => request.purpose === "implement");
    expect(`${again?.brief.opening}\n${again?.brief.followUp}`).toContain("the check verify refused it");
    expect(`${again?.brief.opening}\n${again?.brief.followUp}`).toContain("2 tests failed");
    expect(checks.judged).toHaveLength(2);
  });

  it("are asked again like any gate when one refuses, unless the project says that one is certain", async () => {
    const flaky = new FakeChecks();
    flaky.onChecks = () =>
      flaky.judged.length === 1
        ? { kind: "failed", gate: "verify", detail: "timed out" }
        : { kind: "passed" };
    const asked = await delivered(checked, flaky, patient);
    expect(asked.kinds.filter((kind) => kind === "GatesAskedAgain")).toHaveLength(1);
    expect(asked.kinds).not.toContain("GatesFailed");

    const strict = new FakeChecks();
    strict.onChecks = () =>
      strict.judged.length === 1
        ? { kind: "failed", gate: "mutation", detail: "3 unnoticed" }
        : { kind: "passed" };
    const believed = await delivered(checked, strict, patient);
    expect(believed.kinds).not.toContain("GatesAskedAgain");
    expect(believed.kinds.filter((kind) => kind === "GatesFailed")).toHaveLength(1);
  });

  it("keep the end of what a check said, when it said more than a report holds", async () => {
    const checks = new FakeChecks();
    const long = `${"x".repeat(5_000)}the last words`;
    checks.onChecks = () => ({ kind: "failed", gate: "verify", detail: long });
    const app = testApplication({
      project: checked,
      checks,
      policy: PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 }),
    });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const failed = (await historyOf(app, stream))
      .map((event) => event.body)
      .find((body) => body.type === "GatesFailed");
    if (failed?.type !== "GatesFailed") throw new Error("The gates did not fail.");
    expect(failed.detail.endsWith("the last words")).toBe(true);
    expect(failed.detail.startsWith("[the start of the output is not shown]")).toBe(true);
  });
});

describe("a project file that names checks at its remote", () => {
  it("has an hour for them and no check that is certain, unless it says otherwise", () => {
    const plain = ProjectConfigSchema.parse({ ...TEST_PROJECT, remote, checks: { repository: "acme/shop" } });
    expect(plain.checks).toEqual({ repository: "acme/shop", timeoutMinutes: 60, certain: [] });
  });

  it("says what is missing when it names no program that hands over the secret", () => {
    const bare = { ...TEST_PROJECT, remote: { url: remote.url }, checks: { repository: "acme/shop" } };
    expect(ProjectConfigSchema.safeParse(bare).error?.issues).toEqual([
      {
        code: "custom",
        path: ["checks"],
        message:
          "A project with checks at its remote names the program that hands over its secret, in remote.credentials.",
      },
    ]);
  });

  it.each([
    [
      "no program that hands over the secret",
      { remote: { url: remote.url }, checks: { repository: "acme/shop" } },
    ],
    ["no remote at all", { checks: { repository: "acme/shop" } }],
    ["a repository that is no repository of GitHub", { remote, checks: { repository: "shop" } }],
    ["no time at all", { remote, checks: { repository: "acme/shop", timeoutMinutes: 0 } }],
    ["more than four hours", { remote, checks: { repository: "acme/shop", timeoutMinutes: 241 } }],
    ["a key it does not know", { remote, checks: { repository: "acme/shop", branch: "main" } }],
  ])("is refused with %s", (_what, more) => {
    expect(ProjectConfigSchema.safeParse({ ...TEST_PROJECT, ...more }).success).toBe(false);
  });
});
