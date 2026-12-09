import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import picomatch from "picomatch";
import { describe, expect, it } from "vitest";
import { loadCases } from "./case";
import { extractCase, isTestFile } from "./extract";
import { card, git, setupProject } from "./extract.fixture";

describe("extracting an eval case from a merged card", () => {
  async function extracted() {
    const t = setupProject();
    t.commit("chore: base", { "src/old.test.ts": "old\n", "src/gone.ts": "gone\n" });
    const base = git(t.repo, "rev-parse", "HEAD");
    await t.add(card("APP-1", { title: "Add the answer", risk: "high", acceptance: ["a", "b"] }));
    t.commit("feat(APP-1): add the answer", {
      "src/answer.ts": "export const answer = 42;\n",
      "src/answer.test.ts": "expect(answer).toBe(42);\r\n\n  \n",
      "src/old.test.ts": "old\nand new\n",
      "src/gone.ts": null,
    });
    // Later work on main is not part of the card.
    t.commit("feat(APP-2): later", { "src/later.test.ts": "later\n" });
    await extractCase(t.source, "APP-1");
    const [c] = loadCases(t.evalsDir);
    return { t, base, c };
  }

  it("takes the merge's parent as base and the card's task", async () => {
    const { t, base, c } = await extracted();
    expect(c).toMatchObject({
      id: "APP-1",
      project: "app",
      repo: t.repo,
      base,
      title: "Add the answer",
      description: "Build APP-1.",
      acceptance: ["a", "b"],
      risk: "high",
      writeScope: ["src/**"],
      holdout: false,
      smoke: false,
    });
  });

  it("keeps the added and changed test files, byte for byte, as hidden tests", async () => {
    const { c } = await extracted();
    expect(c?.hiddenTests).toEqual([
      { path: "src/answer.test.ts", content: "expect(answer).toBe(42);\r\n\n  \n" },
      { path: "src/old.test.ts", content: "old\nand new\n" },
    ]);
  });

  it("expects every path the merge changed, deletions included", async () => {
    const { c } = await extracted();
    expect(c?.expectedFiles).toEqual([
      "src/answer.test.ts",
      "src/answer.ts",
      "src/gone.ts",
      "src/old.test.ts",
    ]);
  });

  it("commits the case to the evals repository", async () => {
    const { t } = await extracted();
    expect(git(t.evalsDir, "status", "--porcelain")).toBe("");
    expect(git(t.evalsDir, "log", "-1", "--format=%s")).toContain("APP-1");
    expect(git(t.evalsDir, "show", "--name-only", "--format=", "HEAD")).toBe("cases/APP-1/case.yaml");
  });

  it("matches a path with glob characters only literally", async () => {
    const t = setupProject();
    await t.add(card("APP-1"));
    t.commit("feat(APP-1): route", { "app/(auth)/[id].ts": "x\n", "app/(auth)/[id].test.ts": "y\n" });
    const c = await extractCase(t.source, "APP-1");
    const expected = picomatch(c.expectedFiles, { dot: true });
    expect(expected("app/(auth)/[id].ts")).toBe(true);
    expect(expected("app/auth/i.ts")).toBe(false);
  });

  it("skips a later commit of the card that changed no test", async () => {
    const t = setupProject();
    const merge = await t.merged("APP-1");
    t.commit("docs(APP-1): explain", { "docs/a.md": "a\n" });
    const c = await extractCase(t.source, "APP-1");
    expect(c.base).toBe(git(t.repo, "rev-parse", `${merge}^`));
  });

  it("refuses a card whose merge changed no test file, naming the card", async () => {
    const t = setupProject();
    await t.add(card("APP-1"));
    t.commit("feat(APP-1): no test", { "src/a.ts": "a\n" });
    await expect(extractCase(t.source, "APP-1")).rejects.toThrow(/APP-1.*no test file/);
    expect(loadCases(t.evalsDir)).toEqual([]);
  });

  it("refuses a card that is not merged yet", async () => {
    const t = setupProject();
    await t.add(card("APP-1", { status: "review" }));
    await expect(extractCase(t.source, "APP-1")).rejects.toThrow(/APP-1.*not done/);
  });

  it("refuses a done card with no merge commit", async () => {
    const t = setupProject();
    await t.add(card("APP-1"));
    await expect(extractCase(t.source, "APP-1")).rejects.toThrow(/APP-1.*no merge commit/);
  });

  it("refuses an unknown card", async () => {
    const t = setupProject();
    await expect(extractCase(t.source, "APP-9")).rejects.toThrow(/APP-9/);
  });

  it("refuses a card whose task text quotes a hidden test", async () => {
    const t = setupProject();
    await t.add(
      card("APP-1", { description: 'Make `expect(secretValueOf("APP-1")).toBe("hidden-APP-1");` pass.' }),
    );
    t.commit("feat(APP-1): x", { "src/a.test.ts": 'expect(secretValueOf("APP-1")).toBe("hidden-APP-1");\n' });
    await expect(extractCase(t.source, "APP-1")).rejects.toThrow(/APP-1.*hidden test/);
  });

  it("refuses to overwrite an existing case", async () => {
    const t = setupProject();
    await t.merged("APP-1");
    await extractCase(t.source, "APP-1");
    await expect(extractCase(t.source, "APP-1")).rejects.toThrow(/APP-1.*already/);
  });

  it("refuses an evals folder that is not its own git repository", async () => {
    const t = setupProject();
    await t.merged("APP-1");
    mkdirSync(t.evalsDir);
    writeFileSync(join(t.evalsDir, "x"), "x");
    await expect(extractCase(t.source, "APP-1")).rejects.toThrow(/git repository/);
    expect(existsSync(join(t.evalsDir, "cases", "APP-1"))).toBe(false);
  });
});

describe("recognising test files", () => {
  it.each([
    "src/a.test.ts",
    "src/a.spec.tsx",
    "test/e2e/path.e2e.ts",
    "test/helper.ts",
    "src/__tests__/a.js",
    "pkg/a_test.go",
    "tests/test_a.py",
    "Tests/AppTests/LoginTests.swift",
  ])("takes %s", (path) => expect(isTestFile(path)).toBe(true));

  it.each(["src/a.ts", "docs/spec/overview.md", ".claude/rules/testing.md", "src/latest.ts"])(
    "leaves %s",
    (path) => expect(isTestFile(path)).toBe(false),
  );
});
