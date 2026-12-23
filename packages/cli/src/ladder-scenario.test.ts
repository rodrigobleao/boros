import { reportOn } from "@boros/application";
import { fileAt, messageAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, RequestSchema, reportLines, submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { historyLines } from "./history.ts";
import { settingsFrom } from "./settings.ts";
import { installTestProject, type TestInstallation } from "./testing/installation.ts";

/** These tests run real git, a real database and real commands. Each one may take a few seconds. */
const TIMEOUT_MS = 30_000;

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

/** Every rung of the ladder, each one a name of the scripted runtime so that the history tells them apart. */
const everyRung = settingsFrom({
  routes: {
    implement: { runtime: "scripted" },
    plan: { runtime: "scripted", model: "planner" },
    diagnose: { runtime: "scripted", model: "finds" },
    rescue: { runtime: "scripted", model: "rescue" },
    compete: [
      { runtime: "scripted", model: "first" },
      { runtime: "scripted", model: "second" },
    ],
  },
  isolation: { gates: "open" },
});

/** Delivers a request under those settings, and answers what was said of its stream and what happened to it. */
async function deliver(request: unknown) {
  const app = compose({ ...installed, settings: everyRung });
  try {
    const { stream } = await submit(app, installed.project, RequestSchema.parse(request));
    await work(app, installed.dataDir);
    const history = await app.store.transaction((tx) => tx.eventsOf(stream));
    const events = history.map((event) => event.body);
    return {
      overview: await overview(app),
      history: historyLines(history),
      report: reportLines(await reportOn(app, installed.project)),
      events,
      types: events.map((event) => event.type),
    };
  } finally {
    await app.store.close();
  }
}

/** One run of a step that fails, and the next rung that it leads to. */
const FAILED_RUN = ["RunStarted", "RunFailed"];

describe("a step that keeps failing, with real git and a real database", () => {
  it(
    "is diagnosed, fails the rescue, is won by the second contender and reaches the trunk",
    async () => {
      // Each run leaves a line before it gives up, and only the fifth attempt does the work.
      const hard = {
        stream: "hard",
        intent: "Sell books in the shop.",
        steps: [
          {
            title: "Add the book model",
            script: {
              actions: [
                { kind: "append", path: "tries.txt", content: "a try\n" },
                { kind: "fail", why: "It does not build.", untilAttempt: 5 },
                { kind: "write", path: "model.txt", content: "a book\n" },
              ],
            },
          },
        ],
      };
      const { overview, history, report, events, types } = await deliver(hard);
      const { repository } = installed.project;

      expect(types).toEqual([
        "StreamPlanned",
        ...FAILED_RUN,
        "StepRetryGranted",
        ...FAILED_RUN,
        "DiagnosisStarted",
        "StepDiagnosed",
        "StepRetryGranted",
        ...FAILED_RUN,
        "StepRetryGranted",
        ...FAILED_RUN,
        "StepRetryGranted",
        "RunStarted",
        "RunSucceeded",
        "GatesPassed",
        "StepSealed",
        "ChangeAssessed",
        "StreamMerged",
      ]);
      const runs = events.flatMap((event) => (event.type === "RunStarted" ? [event.route.model] : []));
      expect(runs).toEqual([undefined, undefined, "rescue", "first", "second"]);

      // Six sessions of an agent and a diagnosis.
      expect(overview).toEqual([expect.stringMatching(/^hard {2}merged at [0-9a-f]{10} {2}\(6 sessions, /)]);
      expect(await fileAt(repository, "main", "model.txt")).toBe("a book");
      // The contender started from the last commit that passed: none of the lines of the others is there.
      expect(await fileAt(repository, "main", "tries.txt")).toBe("a try");
      expect(await messageAt(repository, "main")).toContain("Boros-Model: scripted/second");

      const said = history.join("\n");
      expect(said).toContain("diagnosis started, step 1, after a run that gave up, by scripted finds");
      expect(said).toContain("step 1 diagnosed: The scripted diagnoser was told to find a cause.");
      expect(said).toContain(
        "retry granted, step 1, attempt 3, after a run that gave up, handed to the rescue, from the last commit that passed",
      );
      expect(said).toContain(
        "retry granted, step 1, attempt 5, after a run that gave up, handed to contender 2, from the last commit that passed",
      );
      expect(report.slice(4, 10)).toEqual([
        "attempts  1 step tried, 0 finished by the hands that started them",
        "diagnoses 1 asked, 1 answered, 1 step finished after one",
        "rescues   1 step handed to the rescue, 0 finished by it",
        "contender 1  1 step handed over, 0 finished there",
        "contender 2  1 step handed over, 1 finished there",
        "replans   0 new plans of what was left, 0 carried out to the last step",
      ]);
    },
    TIMEOUT_MS,
  );

  it(
    "is planned again into two smaller steps when every rung failed, and reaches the trunk",
    async () => {
      const written = (title: string, path: string) => ({
        title,
        instructions: JSON.stringify({ actions: [{ kind: "write", path, content: `${title}\n` }] }),
      });
      // The scripted planner answers the plan that the intent holds for planning again.
      const smaller = {
        steps: [written("Add the model", "model.txt"), written("Add the endpoint", "endpoint.txt")],
        assumptions: ["The model comes first."],
      };
      const hopeless = {
        stream: "hopeless",
        intent: JSON.stringify({ replan: smaller }),
        steps: [
          {
            title: "Add everything at once",
            script: {
              actions: [
                { kind: "write", path: "everything.txt", content: "half done\n" },
                { kind: "fail", why: "It is too much for one step." },
              ],
            },
          },
        ],
      };
      const { overview, history, report, events, types } = await deliver(hopeless);
      const { repository } = installed.project;

      const sealedStep = ["RunStarted", "RunSucceeded", "GatesPassed", "StepSealed"];
      expect(types).toEqual([
        "StreamPlanned",
        ...FAILED_RUN,
        "StepRetryGranted",
        ...FAILED_RUN,
        "DiagnosisStarted",
        "StepDiagnosed",
        "StepRetryGranted",
        ...FAILED_RUN,
        "StepRetryGranted",
        ...FAILED_RUN,
        "StepRetryGranted",
        ...FAILED_RUN,
        "ReplanningStarted",
        "StreamReplanned",
        ...sealedStep,
        ...sealedStep,
        "ChangeAssessed",
        "StreamMerged",
      ]);
      expect(events.find((event) => event.type === "StreamReplanned")).toMatchObject({
        step: 0,
        steps: smaller.steps,
        assumptions: ["The model comes first."],
      });
      const runs = events.flatMap((event) => (event.type === "RunStarted" ? [event.route.model] : []));
      // After the new plan the stream is back in the hands of its usual route.
      expect(runs).toEqual([undefined, undefined, "rescue", "first", "second", undefined, undefined]);

      // Seven runs, a diagnosis and a new plan.
      expect(overview).toEqual([
        expect.stringMatching(/^hopeless {2}merged at [0-9a-f]{10} {2}\(9 sessions, /),
      ]);
      expect(await fileAt(repository, "main", "model.txt")).toBe("Add the model");
      expect(await fileAt(repository, "main", "endpoint.txt")).toBe("Add the endpoint");
      // What the failed attempts left was put aside before the first of the new steps started.
      await expect(fileAt(repository, "main", "everything.txt")).rejects.toThrow();

      const said = history.join("\n");
      expect(said).toContain("planning again from step 1, after a run that gave up, by scripted planner");
      expect(said).toContain("stream planned again from step 1 in 2 steps: Add the model; Add the endpoint");
      expect(report.slice(4, 10)).toEqual([
        "attempts  3 steps tried, 2 finished by the hands that started them",
        "diagnoses 1 asked, 1 answered, 0 steps finished after one",
        "rescues   1 step handed to the rescue, 0 finished by it",
        "contender 1  1 step handed over, 0 finished there",
        "contender 2  1 step handed over, 0 finished there",
        "replans   1 new plan of what was left, 1 carried out to the last step",
      ]);
    },
    TIMEOUT_MS,
  );
});
