import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { tempDir } from "../../test/temp";
import { type EvalCase, EvalCaseError, loadCases, selectCases } from "./case";
import { ensureEvalsDir } from "./repo";

const BASE = "a".repeat(40);

function validCase(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    project: "boros",
    repo: "~/Dev/boros",
    base: BASE,
    title: "Add a feature",
    acceptance: ["it works"],
    hiddenTests: [{ path: "src/feature.test.ts", content: "test" }],
    expectedFiles: ["src/feature.ts"],
    ...extra,
  };
}

function writeCase(dir: string, folder: string, data: unknown): void {
  mkdirSync(join(dir, "cases", folder), { recursive: true });
  writeFileSync(join(dir, "cases", folder, "case.yaml"), YAML.stringify(data));
}

function loadError(dir: string): EvalCaseError {
  try {
    loadCases(dir);
  } catch (e) {
    if (e instanceof EvalCaseError) return e;
    throw e;
  }
  throw new Error("loadCases did not fail");
}

describe("loading eval cases", () => {
  it("accepts the problem-<card> id of a case made from a failure of boros", () => {
    const dir = tempDir("evals-cases");
    writeCase(dir, "problem-FIX-1", validCase("problem-FIX-1"));
    expect(loadCases(dir).map((c) => c.id)).toEqual(["problem-FIX-1"]);
  });

  it("loads valid cases ordered by id, with defaults", () => {
    const dir = tempDir("evals-cases");
    writeCase(dir, "HEART-2", validCase("HEART-2", { smoke: true }));
    writeCase(dir, "FIX-1", validCase("FIX-1"));
    const cases = loadCases(dir);
    expect(cases.map((c) => c.id)).toEqual(["FIX-1", "HEART-2"]);
    expect(cases[0]).toMatchObject({ holdout: false, smoke: false, risk: "medium", description: "" });
  });

  it("fails naming the case and the missing field", () => {
    const dir = tempDir("evals-cases");
    const { acceptance: _, ...rest } = validCase("HEART-3");
    writeCase(dir, "HEART-3", rest);
    const e = loadError(dir);
    expect(e.caseId).toBe("HEART-3");
    expect(e.field).toBe("acceptance");
    expect(e.message).toMatch(/HEART-3.*acceptance/);
  });

  it("fails naming a nested field", () => {
    const dir = tempDir("evals-cases");
    writeCase(dir, "HEART-4", validCase("HEART-4", { hiddenTests: [{ path: "../escape.ts", content: "" }] }));
    expect(loadError(dir).field).toBe("hiddenTests.0.path");
  });

  it("fails on a short base commit", () => {
    const dir = tempDir("evals-cases");
    writeCase(dir, "HEART-5", validCase("HEART-5", { base: "abc1234" }));
    expect(loadError(dir).field).toBe("base");
  });

  it("fails when the id is not the folder's name", () => {
    const dir = tempDir("evals-cases");
    writeCase(dir, "HEART-6", validCase("HEART-7"));
    const e = loadError(dir);
    expect([e.caseId, e.field]).toEqual(["HEART-6", "id"]);
  });

  it("fails when a case folder has no case file", () => {
    const dir = tempDir("evals-cases");
    mkdirSync(join(dir, "cases", "HEART-8"), { recursive: true });
    expect([loadError(dir).caseId, loadError(dir).field]).toEqual(["HEART-8", "case.yaml"]);
  });
});

describe("selecting eval cases", () => {
  const cases = [
    validCase("A-1", { smoke: true }),
    validCase("A-2", { smoke: true, holdout: true }),
    validCase("A-3", { holdout: true }),
    validCase("A-4"),
  ].map((c) => ({ ...c, holdout: c.holdout ?? false, smoke: c.smoke ?? false }) as EvalCase);
  const ids = (list: EvalCase[]) => list.map((c) => c.id);

  it("takes the smoke subset, the full suite or one case", () => {
    expect(ids(selectCases(cases, { kind: "smoke" }, false))).toEqual(["A-1", "A-2"]);
    expect(ids(selectCases(cases, { kind: "full" }, false))).toEqual(["A-1", "A-2", "A-3", "A-4"]);
    expect(ids(selectCases(cases, { kind: "case", id: "A-3" }, false))).toEqual(["A-3"]);
  });

  it("skips hold-out cases in a tuning run", () => {
    expect(ids(selectCases(cases, { kind: "smoke" }, true))).toEqual(["A-1"]);
    expect(ids(selectCases(cases, { kind: "full" }, true))).toEqual(["A-1", "A-4"]);
    expect(ids(selectCases(cases, { kind: "case", id: "A-3" }, true))).toEqual([]);
  });

  it("rejects an unknown case", () => {
    expect(() => selectCases(cases, { kind: "case", id: "Z-9" }, false)).toThrow(/Z-9/);
  });
});

describe("the eval suite's repository", () => {
  it("is created as a git repository when it does not exist", async () => {
    const dir = join(tempDir("evals-repo"), "boros-evals");
    expect(await ensureEvalsDir(dir)).toBe(dir);
    expect(existsSync(join(dir, ".git"))).toBe(true);
    expect(execFileSync("git", ["log", "--oneline"], { cwd: dir }).toString()).toMatch(/init boros-evals/);
    expect(loadCases(dir)).toEqual([]);
  });

  it("is left alone when it exists", async () => {
    const dir = tempDir("evals-repo");
    await ensureEvalsDir(dir);
    expect(existsSync(join(dir, ".git"))).toBe(false);
  });
});
