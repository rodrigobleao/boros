import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Git } from "../git";
import { ciFixMessage, ciFixProtocol, isTestFile, logTail, saysUnrelated, touchedBaseTests } from "./ci-fix";

const brain = join(import.meta.dirname, "../../../../brain");

function repo() {
  const dir = tempDir("ci-fix");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString().trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@t");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/a.ts"), "a\n");
  writeFileSync(join(dir, "src/a.test.ts"), "test a\n");
  writeFileSync(join(dir, "src/b.test.ts"), "test b\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  git("checkout", "-q", "-b", "card");
  writeFileSync(join(dir, "src/new.test.ts"), "new\n");
  git("add", "-A");
  git("commit", "-qm", "card");
  const before = git("rev-parse", "HEAD");
  const commit = () => {
    git("add", "-A");
    git("commit", "-qm", "fix");
  };
  return { dir, git, before, commit };
}

describe("a CI fix", () => {
  it("is rejected when it modifies or deletes a test file of the default branch", async () => {
    const r = repo();
    writeFileSync(join(r.dir, "src/a.test.ts"), "weakened\n");
    rmSync(join(r.dir, "src/b.test.ts"));
    r.commit();
    expect((await touchedBaseTests(new Git(r.dir), "main", r.before)).sort()).toEqual([
      "src/a.test.ts",
      "src/b.test.ts",
    ]);
  });

  it("may change code and the tests its own card added", async () => {
    const r = repo();
    writeFileSync(join(r.dir, "src/a.ts"), "fixed\n");
    writeFileSync(join(r.dir, "src/new.test.ts"), "new, fixed\n");
    r.commit();
    expect(await touchedBaseTests(new Git(r.dir), "main", r.before)).toEqual([]);
  });

  it("does not count a test file the default branch changed itself", async () => {
    const r = repo();
    r.git("checkout", "-q", "main");
    writeFileSync(join(r.dir, "src/a.test.ts"), "main moved\n");
    r.commit();
    r.git("checkout", "-q", "card");
    r.git("merge", "-q", "--no-edit", "main");
    expect(await touchedBaseTests(new Git(r.dir), "main", r.before)).toEqual([]);
  });

  describe("in a test file of the default branch the card added lines to", () => {
    const BASE = 'it("adds", () => {\n  expect(add(1, 1)).toBe(2);\n});\n';
    const CARD = `${BASE}\nit("subtracts", () => {\n  const x = sub(2,1); expect(x).toBe(1);\n});\n`;

    /** A repository whose card appended a test to `src/a.test.ts`, which the default branch has. */
    function appended() {
      const r = repo();
      r.git("checkout", "-q", "main");
      writeFileSync(join(r.dir, "src/a.test.ts"), BASE);
      r.commit();
      r.git("checkout", "-q", "card");
      r.git("merge", "-q", "--no-edit", "main");
      writeFileSync(join(r.dir, "src/a.test.ts"), CARD);
      r.commit();
      const before = r.git("rev-parse", "HEAD");
      const fix = async (content: string) => {
        writeFileSync(join(r.dir, "src/a.test.ts"), content);
        r.commit();
        return touchedBaseTests(new Git(r.dir), "main", before);
      };
      return { ...r, before, fix };
    }

    const reformatted = `${BASE}\nit("subtracts", () => {\n  const difference = sub(2, 1);\n  expect(difference).toBe(1);\n});\n`;

    it("may reformat and rename the card's own lines", async () => {
      expect(await appended().fix(reformatted)).toEqual([]);
    });

    it("may not change a base line", async () => {
      expect(await appended().fix(CARD.replace("toBe(2)", "toBeDefined()"))).toEqual(["src/a.test.ts"]);
    });

    it("may not delete a base line", async () => {
      expect(await appended().fix(CARD.replace("  expect(add(1, 1)).toBe(2);\n", ""))).toEqual([
        "src/a.test.ts",
      ]);
    });

    it("may not add lines among the base lines", async () => {
      expect(
        await appended().fix(CARD.replace('it("adds"', 'it.skip("none", () => {});\nit("adds"')),
      ).toEqual(["src/a.test.ts"]);
    });

    it("may not delete the file", async () => {
      const r = appended();
      rmSync(join(r.dir, "src/a.test.ts"));
      r.commit();
      expect(await touchedBaseTests(new Git(r.dir), "main", r.before)).toEqual(["src/a.test.ts"]);
    });

    it("may still change its own lines after the branch is rebased onto a default branch that moved", async () => {
      const r = appended();
      r.git("checkout", "-q", "main");
      writeFileSync(join(r.dir, "src/a.test.ts"), `// main's header\n${BASE}`);
      r.commit();
      r.git("checkout", "-q", "card");
      writeFileSync(join(r.dir, "src/a.test.ts"), reformatted);
      r.commit();
      r.git("rebase", "-q", "main");
      expect(await touchedBaseTests(new Git(r.dir), "main", r.before)).toEqual([]);
    });
  });

  it("knows test files across common stacks", () => {
    for (const f of [
      "src/a.test.ts",
      "x/b.spec.js",
      "tests/c.py",
      "pkg/d_test.go",
      "test_e.py",
      "__tests__/f.ts",
    ])
      expect(isTestFile(f)).toBe(true);
    for (const f of ["src/a.ts", "src/testing.ts", "contest/x.ts"]) expect(isTestFile(f)).toBe(false);
  });

  it("sends the fang the failed jobs, their tests, their logs and the protocol", () => {
    const text = ciFixMessage({
      sha: "abcdef0123456789",
      attempt: 2,
      jobs: [
        { runId: 1, job: "test", failedTests: ["src/a.test.ts > adds"], log: "x\nFAIL src/a.test.ts > adds" },
      ],
      protocol: ciFixProtocol(brain),
      rejected: "it changed nothing.",
    });
    expect(text).toContain("CI failed on the pull request at commit abcdef012345. Fix attempt 2 of 3.");
    expect(text).toContain("Your previous fix was rejected: it changed nothing.");
    expect(text).toContain("- `test`: `src/a.test.ts > adds`");
    expect(text).toContain("FAIL src/a.test.ts > adds");
    expect(text).toContain("# CI fix protocol");
  });

  it("keeps the end of a long log", () => {
    const log = Array.from({ length: 1000 }, (_, i) => `line ${i}`).join("\n");
    const tail = logTail(log);
    expect(tail).toContain("line 999");
    expect(tail).not.toContain("line 100\n");
  });

  it("reads an unrelated failure from the fang's report", () => {
    const said = (o: unknown) => `ok\n\`\`\`boros-report\n${JSON.stringify(o)}\n\`\`\``;
    expect(saysUnrelated(said({ status: "done", summary: "flaky", unrelated: true }))).toBe(true);
    expect(saysUnrelated(said({ status: "done", summary: "fixed" }))).toBe(false);
    expect(saysUnrelated("no report")).toBe(false);
  });
});
