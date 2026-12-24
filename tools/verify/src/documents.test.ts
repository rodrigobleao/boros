import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MAX_STEP_TEXT_CHARS } from "./checks/step-texts.ts";
import { MAX_DECISION_RECORD_LINES } from "./constants.ts";
import { documentFindings } from "./documents.ts";
import { listPathsGitDoesNotIgnore } from "./git-paths.ts";

const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..");

const TEXT_OF_EACH_FIXTURE_PATH: Record<string, string> = {
  "AGENTS.md": "# Guide\n\n`pnpm verify`, `pnpm gone`, and `tools/verify`.\n",
  "package.json": JSON.stringify({ scripts: { verify: "vitest" } }),
  "docs/threat-model.md": "# Threats\n\n`gone.test.ts`, `kept.test.ts`\n",
  "docs/design/a-note.md": "# A note\n\n`tools/verify/src/new.ts` (planned), `tools/verify/src/old.ts`\n",
  "docs/adr/0001-a-decision.md": "line\n".repeat(MAX_DECISION_RECORD_LINES + 1),
  "biome.json": JSON.stringify({ plugins: [] }),
  "lint-rules/no-loose-number.grit": "`$number`\n",
  "lint-rules/README.md": "| `boros/no-loose-number` | Everywhere | A number |\n",
  "tools/verify/src/kept.test.ts": "export const kept = 1;\n",
};

const fixtureRoot = mkdtempSync(join(tmpdir(), "boros-verify-documents-"));
const roots = [fixtureRoot];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

for (const [path, text] of Object.entries(TEXT_OF_EACH_FIXTURE_PATH)) {
  mkdirSync(join(fixtureRoot, path, ".."), { recursive: true });
  writeFileSync(join(fixtureRoot, path), text);
}

describe("the documents of a repository", () => {
  it("are read for the paths, scripts, tests, records and lint rules they name", () => {
    const findings = documentFindings({ root: fixtureRoot, paths: Object.keys(TEXT_OF_EACH_FIXTURE_PATH) });

    expect(findings.map((finding) => `${finding.rule} at ${finding.where}`)).toEqual([
      "boros/doc-path at docs/design/a-note.md:3",
      "boros/doc-script at AGENTS.md:3",
      "boros/doc-test at docs/threat-model.md:3",
      "boros/decision-record-length at docs/adr/0001-a-decision.md",
      "boros/decision-record-length at tools/verify/src/constants.ts",
      "boros/lint-rule-registered at biome.json",
    ]);
  });

  it("leave out what is not in the repository: a guide, a threat model, the files of the lint rules", () => {
    const findings = documentFindings({ root: fixtureRoot, paths: ["docs/design/a-note.md"] });

    expect(findings.map((finding) => `${finding.rule} at ${finding.where}`)).toEqual([
      "boros/doc-path at docs/design/a-note.md:3",
      "boros/decision-record-length at tools/verify/src/constants.ts",
    ]);
  });

  it("read a guide that names a script when the root has no package file", () => {
    const findings = documentFindings({ root: fixtureRoot, paths: ["AGENTS.md"] });

    expect(findings.map((finding) => finding.problem)).toContain(
      "It names the script verify, which the package.json of the root does not have.",
    );
  });

  it("are refused when there is none, since the check would have read nothing", () => {
    const findings = documentFindings({ root: fixtureRoot, paths: ["package.json"] });

    expect(findings[0]).toEqual({
      rule: "boros/check-matched-nothing",
      where: "**/*.md",
      problem: "The check boros/doc-path found no file to read, so it would pass having read nothing.",
      fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
    });
  });

  it("hold the skill texts to their format, with the ids that the checks and the lint rules report", () => {
    const libraryRoot = mkdtempSync(join(tmpdir(), "boros-verify-skills-"));
    roots.push(libraryRoot);
    const textOfEachPath: Record<string, string> = {
      ".claude/skills/tests/SKILL.md":
        "---\nname: tests\ndescription: Tests.\nhand-only: true\n---\n# Tests\n\n`boros/no-loose-number`, `boros/kernel-purity`, `boros/doc-test`, `boros/gone`\n",
      ".claude/skills/run.sh": "echo\n",
      "biome.json": JSON.stringify({ overrides: [{ message: "boros/kernel-purity: the clock." }] }),
      "lint-rules/no-loose-number.grit": "`$number`\n",
      "lint-rules/README.md": "| `boros/no-loose-number` |\n| `boros/kernel-purity` |\n",
      "tools/verify/src/checks/a-check.ts": 'export const RULE = "boros/doc-test";\n',
    };
    for (const [path, text] of Object.entries(textOfEachPath)) {
      mkdirSync(join(libraryRoot, path, ".."), { recursive: true });
      writeFileSync(join(libraryRoot, path), text);
    }

    const findings = documentFindings({ root: libraryRoot, paths: Object.keys(textOfEachPath) });

    expect(findings.filter((finding) => finding.rule.startsWith("boros/skill-"))).toEqual([
      expect.objectContaining({ rule: "boros/skill-rule-id", where: ".claude/skills/tests/SKILL.md:8" }),
      expect.objectContaining({ rule: "boros/skill-file", where: ".claude/skills/run.sh" }),
    ]);
    expect(findings.find((finding) => finding.rule === "boros/skill-rule-id")?.problem).toContain(
      "boros/gone",
    );
  });

  it("hold the step texts to their limit and their words", () => {
    const stepsRoot = mkdtempSync(join(tmpdir(), "boros-verify-steps-"));
    roots.push(stepsRoot);
    const textOfEachPath: Record<string, string> = {
      "packages/cli/skills/plan.md": "Plan it. You MUST name the tests.\n",
      "packages/cli/skills/review.md": "a".repeat(MAX_STEP_TEXT_CHARS + 1),
      "packages/cli/skills/old/review.md": "NEVER\n",
    };
    for (const [path, text] of Object.entries(textOfEachPath)) {
      mkdirSync(join(stepsRoot, path, ".."), { recursive: true });
      writeFileSync(join(stepsRoot, path), text);
    }

    const findings = documentFindings({ root: stepsRoot, paths: Object.keys(textOfEachPath) });

    expect(
      findings.filter((finding) => finding.rule === "boros/step-text").map((finding) => finding.where),
    ).toEqual(["packages/cli/skills/plan.md:1", "packages/cli/skills/review.md"]);
  });

  it("of this repository name only what is in it", () => {
    const repository = { root: REPOSITORY_ROOT, paths: listPathsGitDoesNotIgnore(REPOSITORY_ROOT) };

    expect(documentFindings(repository)).toEqual([]);
  });
});
