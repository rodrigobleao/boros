import { describe, expect, it } from "vitest";
import type { ProjectConfig } from "./project.ts";
import { ProjectConfigSchema } from "./project.ts";
import { runUntilIdle } from "./run.ts";
import { sequentialIds } from "./testing/clocks.ts";
import { callsIn, type Death, everyDeath, mortal } from "./testing/deaths.ts";
import { FakeDefectIssues } from "./testing/defect-issues.ts";
import { FakeWorld, TEST_PROJECT, type TestApplication, testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "./testing/requests.ts";
import {
  changeOfNamedTier,
  findDefectsIn,
  PROJECT_WITH_ISSUES,
  READ_AGAIN_POLICY,
  reportsOfDefectsIn,
  secondVerdictsIn,
} from "./testing/second-readings.ts";

const PROJECT_THAT_BOROS_MAY_ASK = ProjectConfigSchema.parse({ ...TEST_PROJECT, improve: {} });
const CALLS_UNTIL_AN_ISSUE_TELLS_THE_DEFECTS = 12;
const CALLS_UNTIL_THE_DEFECTS_ARE_MENDED = 23;

async function work(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

function partsWithDefects(project: ProjectConfig) {
  const world = new FakeWorld();
  world.onChange = changeOfNamedTier;
  findDefectsIn(world, stream);
  const defectIssues = new FakeDefectIssues();
  return { store: new MemoryStore(), world, defectIssues, project, policy: READ_AGAIN_POLICY };
}

async function dieAndGoOn(project: ProjectConfig, death: Death) {
  const parts = partsWithDefects(project);
  const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
  await Promise.race([work(dying.app), dying.died]);
  await dying.atRest();
  const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
  await runUntilIdle(survivor);
  return { ...parts, survivor, history: await historyOf(survivor, stream) };
}

describe("the process dying at any call, with a second reading that finds defects", () => {
  it.each([
    [PROJECT_WITH_ISSUES, CALLS_UNTIL_AN_ISSUE_TELLS_THE_DEFECTS],
    [PROJECT_THAT_BOROS_MAY_ASK, CALLS_UNTIL_THE_DEFECTS_ARE_MENDED],
  ])("dies at every call that the work makes: none is left out", async (project, calls) => {
    expect(await callsIn(testApplication(partsWithDefects(project)), work)).toBe(calls);
  });

  it.each(everyDeath(CALLS_UNTIL_AN_ISSUE_TELLS_THE_DEFECTS))(
    "at call $atCall, $moment it took effect: a new process ends with one issue and one report of it",
    async (death) => {
      const { survivor, history, defectIssues } = await dieAndGoOn(PROJECT_WITH_ISSUES, death);

      expect((await statusOf(survivor, stream)).status).toBe("merged");
      expect(secondVerdictsIn(history)).toHaveLength(1);
      expect([...defectIssues.held.keys()]).toEqual([stream]);
      expect(reportsOfDefectsIn(history)).toEqual([
        { kind: "issue", place: FakeDefectIssues.placeOf(stream) },
      ]);
    },
  );

  it.each(everyDeath(CALLS_UNTIL_THE_DEFECTS_ARE_MENDED))(
    "at call $atCall, $moment it took effect: a new process ends with one stream that mends them",
    async (death) => {
      const { survivor, history, store } = await dieAndGoOn(PROJECT_THAT_BOROS_MAY_ASK, death);

      const streams = await store.transaction((tx) => tx.streams());
      const [mending, ...others] = streams.filter((each) => each !== stream);
      expect(others).toEqual([]);
      expect(reportsOfDefectsIn(history)).toEqual([{ kind: "request", stream: mending }]);
      expect((await statusOf(survivor, stream)).status).toBe("merged");
    },
  );
});
