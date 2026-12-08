import { describe, expect, it } from "vitest";
import { setupProject } from "../evals/extract.fixture";
import { parseEvalCaseArgs, runEvalCases } from "./eval-cases";

describe("boros eval extract and seed arguments", () => {
  it("takes a card and an optional project, boros by default", () => {
    expect(parseEvalCaseArgs(["extract", "HEART-30"])).toEqual({
      verb: "extract",
      card: "HEART-30",
      project: "boros",
    });
    expect(parseEvalCaseArgs(["extract", "APP-1", "app"])).toEqual({
      verb: "extract",
      card: "APP-1",
      project: "app",
    });
    expect(parseEvalCaseArgs(["seed"])).toEqual({ verb: "seed", project: "boros" });
    expect(parseEvalCaseArgs(["seed", "app"])).toEqual({ verb: "seed", project: "app" });
  });

  it.each([
    [["extract"]],
    [["extract", "../x"]],
    [["extract", "APP-1", "app", "more"]],
    [["seed", "app", "more"]],
    [["seed", "--all"]],
    [["run", "--smoke"]],
  ])("is null for %j", (args) => {
    expect(parseEvalCaseArgs(args)).toBeNull();
  });
});

describe("running boros eval extract and seed", () => {
  const deps = (t: ReturnType<typeof setupProject>) => ({
    project: () => t.project,
    backend: t.backend,
    evalsDir: t.evalsDir,
  });

  it("reports the extracted case", async () => {
    const t = setupProject();
    await t.merged("APP-1");
    const out = await runEvalCases(deps(t), { verb: "extract", card: "APP-1", project: "app" });
    expect(out).toContain("APP-1");
    expect(out).toContain("1 hidden test");
  });

  it("reports the seeded suite and the skipped cards", async () => {
    const t = setupProject();
    for (let i = 1; i <= 15; i++) await t.merged(`APP-${i}`);
    await t.merged("APP-99", { acceptance: [] });
    const out = await runEvalCases(deps(t), { verb: "seed", project: "app" });
    expect(out).toContain("15 cases (5 holdout, 5 smoke)");
    expect(out).toMatch(/skipped.*APP-99.*acceptance/);
  });
});
