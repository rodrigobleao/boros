import { describe, expect, it } from "vitest";
import { isSkillText, skillTextFindings } from "../skill-texts.ts";

const PATH = ".claude/skills/tests/SKILL.md";

const SKILL_TEXT = {
  path: PATH,
  text: "---\nname: tests\ndescription: How to write a test.\n---\n\n# Tests\n\n## In short\n\nA body.\n",
};

const RULE_IDS = new Set(["boros/no-comment"]);

describe("the files of the folder of skill texts", () => {
  it("read as texts only the SKILL.md right in the folder of each skill", () => {
    expect(
      [
        PATH,
        ".claude/skills/tests/more/SKILL.md",
        ".claude/skills/SKILL.md",
        ".claude/skills/tests/mutation.md",
        "packages/cli/s/a/SKILL.md",
      ].filter(isSkillText),
    ).toEqual([PATH]);
  });

  function strayFiles(repositoryPaths: readonly string[]): string[] {
    return skillTextFindings({ repositoryPaths, skillTexts: [SKILL_TEXT], ruleIds: RULE_IDS }).map(
      (finding) => `${finding.rule} at ${finding.where}`,
    );
  }

  it("hold for a text and the reference files in its folder", () => {
    expect(
      strayFiles([
        PATH,
        ".claude/skills/tests/mutation.md",
        ".claude/skills/tests/more/ports.md",
        "docs/a.py",
      ]),
    ).toEqual([]);
  });

  it("refuse a file that is not markdown, one outside the folder of a skill, and one of a folder with no text", () => {
    expect(
      strayFiles([
        PATH,
        ".claude/skills/tests/run.sh",
        ".claude/skills/README.md",
        ".claude/skills/notes/a.md",
        ".claude/skills/tests/SKILL.md.bak",
      ]),
    ).toEqual([
      "boros/skill-file at .claude/skills/tests/run.sh",
      "boros/skill-file at .claude/skills/README.md",
      "boros/skill-file at .claude/skills/notes/a.md",
      "boros/skill-file at .claude/skills/tests/SKILL.md.bak",
    ]);
  });

  it("say how to fix a file that does not belong", () => {
    const [finding] = skillTextFindings({
      repositoryPaths: [".claude/skills/README.md"],
      skillTexts: [],
      ruleIds: RULE_IDS,
    });

    expect(finding).toEqual({
      rule: "boros/skill-file",
      where: ".claude/skills/README.md",
      problem:
        "It is in .claude/skills/, and it is neither the SKILL.md of a skill nor a .md file in the folder of one.",
      fix: "Move it out of .claude/skills/, or make it a reference file: a .md file in the folder of a skill that has its SKILL.md.",
    });
  });
});
