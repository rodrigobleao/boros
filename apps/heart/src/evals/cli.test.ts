import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { SettingsStore } from "../settings/store";
import { loadCases } from "./case";
import { formatSuite, parseEvalArgs, parseFromProblemArgs, runFromProblem } from "./cli";
import { card, setupProject } from "./extract.fixture";
import type { SuiteResult } from "./store";

describe("boros eval run arguments", () => {
  it("takes one selection and an optional --tuning", () => {
    expect(parseEvalArgs(["run", "--smoke"])).toEqual({ selection: { kind: "smoke" }, tuning: false });
    expect(parseEvalArgs(["run", "--full", "--tuning"])).toEqual({
      selection: { kind: "full" },
      tuning: true,
    });
    expect(parseEvalArgs(["run", "--tuning", "--case", "HEART-30"])).toEqual({
      selection: { kind: "case", id: "HEART-30" },
      tuning: true,
    });
  });

  it("is null without exactly one selection or with anything unknown", () => {
    expect(parseEvalArgs(["run"])).toBeNull();
    expect(parseEvalArgs(["run", "--tuning"])).toBeNull();
    expect(parseEvalArgs(["run", "--smoke", "--full"])).toBeNull();
    expect(parseEvalArgs(["run", "--case"])).toBeNull();
    expect(parseEvalArgs(["run", "--case", "--smoke"])).toBeNull();
    expect(parseEvalArgs(["run", "--smoke", "--other"])).toBeNull();
    expect(parseEvalArgs(["list", "--smoke"])).toBeNull();
  });
});

describe("eval report", () => {
  it("prints pass@1 and pass^k per case and for the suite", () => {
    const attempt = (passed: boolean) => ({
      attempt: 1,
      passed,
      checksPassed: passed,
      hiddenPassed: passed,
      changedFiles: [],
      unexpectedFiles: [],
      reportStatus: "done",
      tokens: 0,
      costUsd: 0,
      durationMs: 0,
      error: null,
    });
    const suite: SuiteResult = {
      runId: "r",
      selection: "smoke",
      tuning: true,
      brainVersion: "1.2.3",
      runtime: "fake",
      model: "fake-standard",
      k: 3,
      passAt1: 0.5,
      passHatK: 0.5,
      cases: [
        { id: "A-1", passAt1: 1, passHatK: 1, attempts: [attempt(true), attempt(true), attempt(true)] },
        { id: "A-2", passAt1: 0, passHatK: 0, attempts: [attempt(false), attempt(true), attempt(false)] },
      ],
      startedAt: "",
      endedAt: "",
    };
    const out = formatSuite(suite);
    expect(out).toContain("A-1   pass@1 1  pass^3 1  (3/3 attempts passed)");
    expect(out).toContain("A-2   pass@1 0  pass^3 0  (1/3 attempts passed)");
    expect(out).toContain("suite  pass@1 50%  pass^3 50%  (2 cases)");
    expect(out).toContain("(tuning)");
  });
});

describe("boros eval from-problem", () => {
  it("takes one card and an optional project", () => {
    expect(parseFromProblemArgs(["from-problem", "FIX-1"])).toEqual({ card: "FIX-1", project: "boros" });
    expect(parseFromProblemArgs(["from-problem", "FIX-1", "app"])).toEqual({ card: "FIX-1", project: "app" });
    expect(parseFromProblemArgs(["from-problem"])).toBeNull();
    expect(parseFromProblemArgs(["from-problem", "nope"])).toBeNull();
    expect(parseFromProblemArgs(["from-problem", "FIX-1", "app", "x"])).toBeNull();
    expect(parseFromProblemArgs(["extract", "FIX-1"])).toBeNull();
  });

  async function merged(title: string) {
    const t = setupProject();
    await t.merged("FIX-1", { type: "fix", title });
    const root = tempDir("from-problem-cli");
    const brain = join(import.meta.dirname, "../../../../brain");
    const settings = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(root, "settings.yaml"),
      changelogFile: join(root, "changelog.jsonl"),
    });
    settings.update({ evals: { dir: t.evalsDir } });
    let runs = 0;
    const deps = {
      project: t.project,
      backend: t.backend,
      db: new Db(":memory:"),
      settings: settings.get(),
      storesDir: join(root, "stores"),
      workDir: join(root, "work"),
      hiddenDirs: [],
      brainVersion: "1.0.0",
      // The base's run fails, the merge's passes.
      checks: async () => ({ ok: runs++ % 2 === 1, output: "" }),
    };
    return { t, deps };
  }

  it("prints the case id of an already merged card the heart filed", async () => {
    const { t, deps } = await merged("Flaky CI on app's main: src/a.test.ts");
    expect(await runFromProblem(deps, "FIX-1")).toEqual({
      ok: true,
      text: "problem-FIX-1: case added (holdout: yes)",
    });
    expect(loadCases(t.evalsDir).map((c) => c.id)).toEqual(["problem-FIX-1"]);
    expect(t.backend.comments.at(-1)?.body).toContain("`problem-FIX-1` (holdout: yes)");
  });

  it("prints why a case was refused", async () => {
    const { deps } = await merged("Flaky CI on app's main: src/a.test.ts");
    await runFromProblem(deps, "FIX-1");
    expect(await runFromProblem(deps, "FIX-1")).toEqual({
      ok: false,
      text: "FIX-1: no eval case: the case problem-FIX-1 already exists in the eval suite",
    });
  });

  it("refuses a card the heart did not file, and a card that does not exist", async () => {
    const { t, deps } = await merged(card("FIX-1").title);
    expect((await runFromProblem(deps, "FIX-1")).text).toBe(
      "FIX-1: no eval case: the heart did not file it for a failure of its own",
    );
    expect((await runFromProblem(deps, "FIX-9")).text).toBe(
      "FIX-9: no eval case: project app has no such card",
    );
    expect(t.backend.comments).toEqual([]);
  });
});
