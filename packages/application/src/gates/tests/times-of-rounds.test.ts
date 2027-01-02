import { EffectIdSchema, EffectSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { PendingEffect } from "../../ports.ts";
import { type ProjectConfig, ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { benchWithEntryGate } from "../../testing/entry-gates.ts";
import { first, second } from "../../testing/entry-line.ts";
import { TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import type { FakeGate, ScriptedRound } from "../../testing/gate-rounds.ts";
import { letBatchBeJudged } from "../../testing/judged-batch.ts";
import { namesOfGatesIn } from "../../testing/rehearsals.ts";
import { historyOf, oneStep, plan, stream } from "../../testing/requests.ts";
import { timesOfFakeGates } from "../../testing/times-of-gates.ts";
import { carryOutGates } from "../carry-out-gates.ts";

const timedProject = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup: [{ name: "install", command: ["install-it"], timeoutMs: 40_000 }],
  gates: [
    { name: "types", command: ["check-the-types"], timeoutMs: 50_000 },
    { name: "tests", command: ["run-the-tests"], timeoutMs: 180_000 },
    { name: "lint", command: ["read-the-style"], timeoutMs: 60_000 },
  ],
});
const checkedAtEveryStep = ProjectConfigSchema.parse({
  ...timedProject,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop", everyStep: true },
});

const TOOK_MS: Readonly<Record<string, number>> = { install: 0, types: 7_000, tests: 29_000, lint: 3_000 };
const INSTALL = { gate: "install", tookMs: 0, limitMs: 40_000 };
const TYPES = { gate: "types", tookMs: 7_000, limitMs: 50_000 };
const TESTS = { gate: "tests", tookMs: 29_000, limitMs: 180_000 };
const LINT = { gate: "lint", tookMs: 3_000, limitMs: 60_000 };

function measureEachGate(app: TestApplication, ofTests: FakeGate = { kind: "passed" }): void {
  app.world.onGate = ({ name }) => ({
    ...(name === "tests" ? ofTests : { kind: "passed" }),
    tookMs: TOOK_MS[name] ?? 0,
  });
}

const gatesOfStep: PendingEffect = {
  id: EffectIdSchema.parse("gates-of-the-step"),
  stream,
  origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
  effect: EffectSchema.parse({ kind: "RunGates", ask: 4, purpose: "step" }),
};

async function answerOfStep(project: ProjectConfig, prepare: (app: TestApplication) => void) {
  const app = testApplication({ project });
  prepare(app);
  await app.workspaces.prepare(project, stream);
  return carryOutGates(app, project, gatesOfStep, { purpose: "step" });
}

async function eventsAfterWork(app: TestApplication) {
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return (await historyOf(app, stream)).map(({ body }) => body);
}

describe("how long each command of a round took, as its report says it", () => {
  it("is said of the setup and the gates, in order and beside their limits, when the round passed", async () => {
    const answer = await answerOfStep(timedProject, measureEachGate);
    expect(answer).toMatchObject({ outcome: { kind: "passed", times: [INSTALL, TYPES, TESTS, LINT] } });
  });

  it("is said where the checks at the remote are next", async () => {
    expect(await answerOfStep(checkedAtEveryStep, measureEachGate)).toStrictEqual({
      type: "ReportLocalGatesPassed",
      times: [INSTALL, TYPES, TESTS, LINT],
    });
  });

  it.each([
    { kind: "failed", ended: { kind: "refused", printed: "1 failed" } },
    { kind: "could_not_run", ended: { kind: "ended_by_signal", exitCode: null, printed: "" } },
  ] satisfies { kind: string; ended: FakeGate }[])(
    "is said of the commands up to the one that $kind, and of none that never ran",
    async ({ kind, ended }) => {
      const answer = await answerOfStep(timedProject, (app) => measureEachGate(app, ended));
      expect(answer).toMatchObject({ outcome: { kind, gate: "tests", times: [INSTALL, TYPES, TESTS] } });
    },
  );

  it("leaves out a command whose time was not measured, and says nothing when none was", async () => {
    const unmeasured = { gate: "types", tookMs: undefined, limitMs: 50_000 };
    const scripted = (times: ScriptedRound["times"]) =>
      answerOfStep(checkedAtEveryStep, (app) => {
        app.world.onGates = () => ({ kind: "passed", times });
      });
    expect(await scripted([INSTALL, unmeasured, TESTS])).toStrictEqual({
      type: "ReportLocalGatesPassed",
      times: [INSTALL, TESTS],
    });
    expect(await scripted([unmeasured])).toStrictEqual({ type: "ReportLocalGatesPassed" });
  });
});

describe("how long each command of a round took, in the log of a stream", () => {
  it("is held once, where the checks at the remote begin to be awaited, and not by what they answer", async () => {
    const app = testApplication({ project: checkedAtEveryStep });
    measureEachGate(app);
    const events = await eventsAfterWork(app);
    expect(events.filter((body) => "times" in body)).toStrictEqual([
      { type: "ChecksAwaited", purpose: "step", times: [INSTALL, TYPES, TESTS, LINT] },
    ]);
    expect(events.filter(({ type }) => type === "GatesPassed")).toHaveLength(2);
  });

  it("is held by the round before the trunk, with its setup and its own gates", async () => {
    const { app } = benchWithEntryGate();
    const passed = (await eventsAfterWork(app)).filter(({ type }) => type === "GatesPassed");
    expect(passed.at(-1)).toMatchObject({
      purpose: "entry",
      times: timesOfFakeGates("install", "sandbox"),
    });
  });

  it("is held by the last of a batch, whose round before the trunk judged all, and by no other of it", async () => {
    const { app, goOn } = await letBatchBeJudged([first, second]);
    const readTimesAtEntry = async (judged: typeof first) =>
      (await historyOf(app, judged)).flatMap(({ body }) =>
        body.type === "GatesPassed" && body.purpose === "entry" ? [body.times] : [],
      );
    const before = { first: await readTimesAtEntry(first), second: await readTimesAtEntry(second) };
    await goOn();
    expect(await readTimesAtEntry(first)).toEqual(before.first);
    expect(await readTimesAtEntry(second)).toEqual([
      ...before.second,
      timesOfFakeGates("install", "sandbox"),
    ]);
  });

  it("leaves out what was not measured of the round before the trunk", async () => {
    const { app } = benchWithEntryGate();
    const { world } = app;
    const onGates = world.onGates;
    world.onGates = (request, isGivenUp) =>
      namesOfGatesIn(request).includes("sandbox")
        ? { kind: "passed", times: [{ gate: "sandbox", tookMs: undefined, limitMs: 300_000 }] }
        : onGates(request, isGivenUp);
    const passed = (await eventsAfterWork(app)).filter(({ type }) => type === "GatesPassed");
    expect(passed.at(-1)).toMatchObject({ purpose: "entry", gates: ["sandbox"] });
    expect(passed.at(-1)).not.toHaveProperty("times");
  });

  it("keeps the time of every command of the longest round that a project file may ask for", async () => {
    const commands = (kind: string) =>
      Array.from({ length: 12 }, (_, place) => ({ name: `${kind}-${place}`, command: ["check"] }));
    const longest = { ...TEST_PROJECT, setup: commands("setup"), gates: commands("gate") };
    const oneMore = { ...longest, gates: [...longest.gates, { name: "one-more", command: ["check"] }] };
    expect(ProjectConfigSchema.safeParse(oneMore).success).toBe(false);

    const app = testApplication({ project: ProjectConfigSchema.parse(longest) });
    const [passed] = (await eventsAfterWork(app)).filter(({ type }) => type === "GatesPassed");
    const names = [...longest.setup, ...longest.gates].map(({ name }) => name);
    expect(names).toHaveLength(24);
    expect(passed).toMatchObject({ purpose: "step", times: timesOfFakeGates(...names) });
  });
});
