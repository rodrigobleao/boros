import { EffectIdSchema, EffectSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { carryOutChecks, carryOutGates } from "../../gates/carry-out-gates.ts";
import type { PendingEffect } from "../../ports.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { callsIn } from "../../testing/deaths.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, stream } from "../../testing/requests.ts";
import { timesOfFakeGates } from "../../testing/times-of-gates.ts";

const gatesOf: PendingEffect = {
  id: EffectIdSchema.parse("gates-of-the-step"),
  stream,
  origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
  effect: EffectSchema.parse({ kind: "RunGates", ask: 4, purpose: "step" }),
};
const checksOf: PendingEffect = {
  ...gatesOf,
  id: EffectIdSchema.parse("checks-of-the-step"),
  effect: EffectSchema.parse({ kind: "AwaitChecks", ask: 5, purpose: "step" }),
};
const OF_A_STEP = { purpose: "step", ask: 5 } as const;

const TRUNK_AT_THE_START = "0000000000000000000000000000000000000000";
const FIRST_COMMIT_AFTER_THE_TRUNK = "0000000000000000000000000000000000000001";
const SECOND_COMMIT_AFTER_THE_TRUNK = "0000000000000000000000000000000000000002";

const preparedProject = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup: [{ name: "install", command: ["install-it"] }],
  gates: [
    { name: "types", command: ["check-the-types"] },
    { name: "tests", command: ["run-the-tests"] },
    { name: "lint", command: ["read-the-style"] },
  ],
});

const preparedProjectWithChecks = ProjectConfigSchema.parse({
  ...preparedProject,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop" },
});
const preparedProjectCheckedAtEveryStep = ProjectConfigSchema.parse({
  ...preparedProjectWithChecks,
  checks: { repository: "acme/shop", everyStep: true },
});

const GATES_WITHOUT_THE_SETUP = ["types", "tests", "lint"];
const MEASURED = { times: timesOfFakeGates("install", "types", "tests", "lint") };
const PASSED_AS_A_WHOLE = {
  type: "GatesPassed",
  purpose: "change",
  commit: SECOND_COMMIT_AFTER_THE_TRUNK,
  gates: GATES_WITHOUT_THE_SETUP,
  remote: true,
};
const JUDGED_AS_A_WHOLE = { ...PASSED_AS_A_WHOLE, trunkUnder: TRUNK_AT_THE_START };

describe("a round that passed on this machine", () => {
  it("names the commit it judged and the gates of the project in their order, and leaves the setup out", async () => {
    const app = testApplication({ project: preparedProject });
    await app.workspaces.prepare(preparedProject, stream);

    expect(await carryOutGates(app, preparedProject, gatesOf, OF_A_STEP)).toStrictEqual({
      type: "ReportGates",
      outcome: {
        kind: "passed",
        commit: FIRST_COMMIT_AFTER_THE_TRUNK,
        gates: GATES_WITHOUT_THE_SETUP,
        ...MEASURED,
      },
    });
    const ran = app.world.rounds.flatMap((round) => round.gates.map((gate) => gate.name));
    expect(ran).toEqual(["install", "types", "tests", "lint"]);
  });

  it.each([
    { where: "on this machine alone", project: preparedProject, ofStep: MEASURED, ofChange: [] },
    {
      where: "at the remote once the change is whole",
      project: preparedProjectWithChecks,
      ofStep: MEASURED,
      ofChange: [JUDGED_AS_A_WHOLE],
    },
    {
      where: "at the remote after every step",
      project: preparedProjectCheckedAtEveryStep,
      ofStep: { remote: true, trunkUnder: TRUNK_AT_THE_START },
      ofChange: [PASSED_AS_A_WHOLE],
    },
  ])("$where is in the log with its commit and its gates", async ({ project, ofStep, ofChange }) => {
    const app = testApplication({ project });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const passed = (await historyOf(app, stream)).filter(({ body }) => body.type === "GatesPassed");
    expect(passed.map(({ body }) => body)).toStrictEqual([
      {
        type: "GatesPassed",
        purpose: "step",
        commit: FIRST_COMMIT_AFTER_THE_TRUNK,
        gates: GATES_WITHOUT_THE_SETUP,
        ...ofStep,
      },
      ...ofChange,
    ]);
  });
});

async function passedOnThisMachine() {
  const app = testApplication({ project: preparedProjectCheckedAtEveryStep });
  await app.workspaces.prepare(preparedProjectCheckedAtEveryStep, stream);
  expect(await carryOutGates(app, preparedProjectCheckedAtEveryStep, gatesOf, OF_A_STEP)).toEqual({
    type: "ReportLocalGatesPassed",
    ...MEASURED,
  });
  return app;
}

function passedAtTheRemoteOn(commit: string, trunkUnder: string) {
  const outcome = { kind: "passed", commit, gates: GATES_WITHOUT_THE_SETUP, remote: true, trunkUnder };
  return { type: "ReportGates", outcome };
}

describe("a round whose checks at the remote passed", () => {
  it("names the candidate that was kept, and not the commit made of it on a trunk that moved", async () => {
    const app = await passedOnThisMachine();
    app.world.memory.repository.land("notes.txt", "from elsewhere\n");

    const answer = await carryOutChecks(app, preparedProjectCheckedAtEveryStep, checksOf, OF_A_STEP);
    expect(answer).toStrictEqual(passedAtTheRemoteOn(FIRST_COMMIT_AFTER_THE_TRUNK, app.world.trunk));
    expect(app.world.candidates.offered).toHaveLength(1);
    expect(app.world.candidates.offered).not.toContain(FIRST_COMMIT_AFTER_THE_TRUNK);
  });

  it("names the candidate that was renewed when none is kept any more", async () => {
    const app = await passedOnThisMachine();
    app.world.keptCandidate = async () => undefined;

    const answer = await carryOutChecks(app, preparedProjectCheckedAtEveryStep, checksOf, OF_A_STEP);
    expect(answer).toStrictEqual(passedAtTheRemoteOn(SECOND_COMMIT_AFTER_THE_TRUNK, TRUNK_AT_THE_START));
  });

  it("names the gates alone, and makes no call that a process could die at, when the project names no checks any more", async () => {
    const app = await passedOnThisMachine();

    expect(await carryOutChecks(app, preparedProject, checksOf, OF_A_STEP)).toStrictEqual({
      type: "ReportGates",
      outcome: { kind: "passed", gates: GATES_WITHOUT_THE_SETUP },
    });
    expect(
      await callsIn(app, (counted) => carryOutChecks(counted, preparedProject, checksOf, OF_A_STEP)),
    ).toBe(0);
  });
});
