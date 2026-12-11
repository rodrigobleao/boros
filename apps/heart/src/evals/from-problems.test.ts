import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { SettingsStore } from "../settings/store";
import { loadCases } from "./case";
import { card, git, type ProjectFixture, setupProject } from "./extract.fixture";
import {
  caseFromProblem,
  conversionComment,
  draftCase,
  isHeartFailureCard,
  type ProblemCaseDeps,
} from "./from-problems";
import type { ChecksRunner } from "./run";

const brain = join(import.meta.dirname, "../../../../brain");

function settingsFor(evalsDir: string) {
  const root = tempDir("from-problems-settings");
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(root, "settings.yaml"),
    changelogFile: join(root, "changelog.jsonl"),
  });
  settings.update({ evals: { dir: evalsDir } });
  return settings.get();
}

/** Checks that pass once the feature exists: the hidden test fails at the base and passes at the merge. */
const featureChecks =
  (id = "FIX-1"): ChecksRunner =>
  async ({ cwd }) => {
    const hidden = existsSync(join(cwd, `src/${id}.test.ts`));
    return { ok: !hidden || existsSync(join(cwd, `src/${id}.ts`)), output: "" };
  };

async function merged(extra: Parameters<ProjectFixture["merged"]>[1] = {}) {
  const t = setupProject();
  await t.merged("FIX-1", extra);
  return t;
}

function deps(t: ProjectFixture, extra: Partial<ProblemCaseDeps> = {}): ProblemCaseDeps {
  const root = tempDir("from-problems-work");
  return {
    project: t.project,
    settings: settingsFor(t.evalsDir),
    storesDir: join(root, "stores"),
    workDir: join(root, "work"),
    hiddenDirs: [],
    brainVersion: "9.8.7",
    checks: featureChecks(),
    ...extra,
  };
}

const fixCard = (extra = {}) => card("FIX-1", { type: "fix", ...extra });

describe("a case made from a heart failure card", () => {
  it("writes problem-<card> from the merge and commits it with card, repo sha and brain version", async () => {
    const t = await merged();
    const head = git(t.repo, "rev-parse", "HEAD");
    const result = await caseFromProblem(deps(t), fixCard());
    expect(result).toEqual({ kind: "added", caseId: "problem-FIX-1", holdout: true });
    const [c] = loadCases(t.evalsDir);
    expect(c).toMatchObject({
      id: "problem-FIX-1",
      base: git(t.repo, "rev-parse", "HEAD^"),
      title: "Feature FIX-1",
      description: "Build FIX-1.",
      acceptance: ["FIX-1 works"],
      expectedFiles: ["src/FIX-1.test.ts", "src/FIX-1.ts"],
      smoke: false,
      holdout: true,
    });
    expect(c?.hiddenTests.map((h) => h.path)).toEqual(["src/FIX-1.test.ts"]);
    const message = git(t.evalsDir, "log", "-1", "--format=%B");
    expect(message).toContain("FIX-1");
    expect(message).toContain(head);
    expect(message).toContain("brain 9.8.7");
  });

  it("masks secrets of the recorded error in the case text and leaves hidden tests out of it", async () => {
    const token = `ghp_${"a".repeat(36)}`;
    const t = await merged();
    await caseFromProblem(
      deps(t),
      fixCard({
        title: `Heart problem: ${token}`,
        description: `failed with ${token}`,
        acceptance: [`no more ${token}`],
      }),
    );
    const [c] = loadCases(t.evalsDir);
    const text = [c?.title, c?.description, ...(c?.acceptance ?? [])].join("\n");
    expect(text).not.toContain(token);
    expect(text).toContain("[REDACTED GITHUB TOKEN]");
    expect(text).not.toContain("secretValueOf");
  });

  it("refuses when the hidden tests pass at the base commit", async () => {
    const t = await merged();
    const result = await caseFromProblem(
      deps(t, { checks: async () => ({ ok: true, output: "" }) }),
      fixCard(),
    );
    expect(result).toEqual({
      kind: "refused",
      reason: "its hidden tests pass at the base commit, so they do not show the failure",
    });
    expect(loadCases(t.evalsDir)).toEqual([]);
  });

  it("refuses when the hidden tests fail at the merge commit", async () => {
    const t = await merged();
    const result = await caseFromProblem(
      deps(t, { checks: async () => ({ ok: false, output: "" }) }),
      fixCard(),
    );
    expect(result).toEqual({ kind: "refused", reason: "its hidden tests fail at the merge commit" });
    expect(loadCases(t.evalsDir)).toEqual([]);
  });

  it("replays the base without the feature and the merge with it, with the case's tests in both", async () => {
    const t = await merged();
    const seen: Array<{ feature: boolean; test: boolean; command: string }> = [];
    const d = deps(t, {
      checks: async (args) => {
        const run = {
          feature: existsSync(join(args.cwd, "src/FIX-1.ts")),
          test: existsSync(join(args.cwd, "src/FIX-1.test.ts")),
          command: args.command,
        };
        seen.push(run);
        return featureChecks()(args);
      },
    });
    await caseFromProblem(d, fixCard());
    const command = d.settings.evals.checks;
    expect(seen).toEqual([
      { feature: false, test: true, command },
      { feature: true, test: true, command },
    ]);
    expect(existsSync(d.workDir)).toBe(false);
  });

  it("refuses a merge that changed no test file", async () => {
    const t = setupProject();
    t.commit("fix(FIX-1): change code only", { "src/a.ts": "a\n" });
    const result = await caseFromProblem(deps(t), fixCard());
    expect(result).toEqual({ kind: "refused", reason: "its merge changed no test file" });
  });

  it("refuses a case that already exists", async () => {
    const t = await merged();
    await caseFromProblem(deps(t), fixCard());
    const again = await caseFromProblem(deps(t), fixCard());
    expect(again).toEqual({
      kind: "refused",
      reason: "the case problem-FIX-1 already exists in the eval suite",
    });
  });

  it("holds a new case out only while fewer than 30% of the suite is held out", async () => {
    const t = setupProject();
    const holdouts: boolean[] = [];
    for (const id of ["FIX-1", "FIX-2", "FIX-3", "FIX-4"]) {
      await t.merged(id, { type: "fix" });
      const result = await caseFromProblem(deps(t, { checks: featureChecks(id) }), card(id, { type: "fix" }));
      holdouts.push(result.kind === "added" && result.holdout);
    }
    // 0 of 0, then 1 of 1, 1 of 2, 1 of 3 held out: 33% is not fewer than 30%.
    expect(holdouts).toEqual([true, false, false, false]);
    expect(loadCases(t.evalsDir).some((c) => c.smoke)).toBe(false);
  });

  it("names the step that failed when the conversion throws", async () => {
    const t = await merged();
    const broken = deps(t, {
      checks: async () => {
        throw new Error("sandbox broke");
      },
    });
    await expect(caseFromProblem(broken, fixCard())).rejects.toMatchObject({
      step: "replaying the case",
      message: expect.stringContaining("sandbox broke"),
    });
    expect(existsSync(broken.workDir)).toBe(false);
  });

  it("says in the issue comment which case was added and whether it is holdout", () => {
    expect(conversionComment({ kind: "added", caseId: "problem-FIX-1", holdout: false })).toBe(
      "### Eval case\n\nAdded the eval case `problem-FIX-1` (holdout: no) from this merge.",
    );
    expect(conversionComment({ kind: "refused", reason: "its merge changed no test file" })).toBe(
      "### Eval case\n\nNo eval case from this merge: its merge changed no test file.",
    );
  });
});

describe("which cards the heart filed for its own failures", () => {
  const db = () => {
    const d = new Db(":memory:");
    d.kvSet("problem.filed.0123456789abcdef", "FIX-1");
    return d;
  };

  it("takes a card recorded under problem.filed.*", () => {
    const filed = fixCard({ title: "Heart problem in heart: boom" });
    expect(isHeartFailureCard(db(), filed)).toBe(true);
  });

  it("takes the CI incident service's red main and flaky test cards", () => {
    for (const title of [
      "Main is red: CI fails on web's main at abc1234",
      "Flaky CI on web's main: src/a.test.ts",
    ])
      expect(isHeartFailureCard(db(), card("FIX-2", { type: "fix", title }))).toBe(true);
  });

  it("leaves a card the heart's problem only joined, and any other card", () => {
    expect(isHeartFailureCard(db(), fixCard({ title: "Fix the login" }))).toBe(false);
    expect(isHeartFailureCard(db(), card("FIX-2", { title: "Heart problem in heart: boom" }))).toBe(false);
  });
});

describe("eval case drafts", () => {
  const input = (kind: string) => ({
    project: "app",
    title: "The heart merged twice",
    description: `Seen with ghp_${"b".repeat(36)}.`,
    acceptance: ["a card merges once"],
    source: { kind, link: `https://github.com/me/app/issues/${kind.length}` },
  });

  it.each(["postmortem", "operator-miss", "user-correction"])(
    "writes a %s draft with its source linked, outside the cases, and commits it",
    async (kind) => {
      const evalsDir = join(tempDir("from-problems-drafts"), "evals");
      const path = await draftCase(evalsDir, input(kind));
      expect(path).toMatch(new RegExp(`/drafts/${kind}-[0-9a-f]+\\.yaml$`));
      const draft = YAML.parse(readFileSync(path, "utf8"));
      expect(draft.source).toEqual(input(kind).source);
      expect(draft.description).toBe("Seen with [REDACTED GITHUB TOKEN].");
      expect(loadCases(evalsDir)).toEqual([]);
      expect(git(evalsDir, "status", "--porcelain")).toBe("");
      expect(git(evalsDir, "log", "-1", "--format=%s")).toContain(kind);
    },
  );

  it("refuses a second draft of one source and an unknown kind", async () => {
    const evalsDir = join(tempDir("from-problems-drafts"), "evals");
    await draftCase(evalsDir, input("postmortem"));
    await expect(draftCase(evalsDir, input("postmortem"))).rejects.toThrow("already has a draft");
    await expect(draftCase(evalsDir, input("guess"))).rejects.toThrow();
  });
});
