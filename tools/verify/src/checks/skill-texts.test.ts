import { describe, expect, it } from "vitest";
import {
  isSkillText,
  isSourceOfACheck,
  MAX_TEXT_THROUGH_IN_SHORT_CHARS,
  ruleIdsReportedByChecks,
  skillTextFindings,
} from "./skill-texts.ts";

const PATH = ".claude/skills/tests/SKILL.md";

const RULE_IDS = new Set(["boros/no-comment", "boros/no-loose-number"]);

function textWith(frontMatter: string, body = "# Tests\n\n## In short\n\nA body.\n"): string {
  return `---\n${frontMatter}\n---\n\n${body}`;
}

const GOOD_FRONT_MATTER = "name: tests\ndescription: How to write a test.";

const BODY_WITHOUT_IN_SHORT = "# Tests\n\nA body.\n";

function findingsOfText(text: string, repositoryPaths: readonly string[] = [PATH]) {
  return skillTextFindings({ repositoryPaths, skillTexts: [{ path: PATH, text }], ruleIds: RULE_IDS });
}

function problemsOfText(text: string): string[] {
  return findingsOfText(text).map((finding) => `${finding.rule}: ${finding.problem}`);
}

function inShortOfLength(frontMatter: string, length: number): string {
  const start = textWith(frontMatter, "# Tests\n\n## In short\n\n");
  return `${start}${"a".repeat(length - start.length)}\n## How to think about it\n\nMore.\n`;
}

describe("the front matter of a skill text", () => {
  it("holds when it has the name of its folder and a description", () => {
    expect(findingsOfText(textWith(GOOD_FRONT_MATTER))).toEqual([]);
  });

  it("holds when it says the text is given by hand only", () => {
    expect(findingsOfText(textWith(`${GOOD_FRONT_MATTER}\nhand-only: true`, BODY_WITHOUT_IN_SHORT))).toEqual(
      [],
    );
  });

  it("is refused when the text does not start with one, with the fix", () => {
    expect(findingsOfText("# Tests\n")).toEqual([
      {
        rule: "boros/skill-header",
        where: PATH,
        problem: "It does not start with a front matter.",
        fix: "Start the file with a front matter between two lines of ---: name, the name of its folder; description, what the text is for and when to read it; and hand-only: true if no brief is ever given it.",
      },
    ]);
  });

  it("is refused when it is not YAML", () => {
    expect(problemsOfText(textWith("name: [tests\ndescription: x"))[0]).toMatch(
      /^boros\/skill-header: Its front matter is not YAML: \S/,
    );
  });

  it.each(["applies-to:\n  - packages/kernel/**", "gate: lint"])(
    "is refused when it says which run gets the text: %s",
    (key) => {
      const [finding] = findingsOfText(textWith(`${GOOD_FRONT_MATTER}\n${key}`));
      const name = key.split(":")[0];

      expect(finding).toEqual({
        rule: "boros/skill-header",
        where: PATH,
        problem: `Its front matter says ${name}, and which text a run is given is said by the project file alone, as docs/design/kits.md decides, so that the two places cannot disagree.`,
        fix: `Take ${name} out of the front matter, and turn the text on in the key texts of the project file.`,
      });
    },
  );

  it.each([
    ["a key it does not know", `${GOOD_FRONT_MATTER}\nlicense: MIT`, 'Unrecognized key: "license"'],
    ["a hand-only that is not true or false", `${GOOD_FRONT_MATTER}\nhand-only: yes`, "hand-only"],
    ["no description", "name: tests", "description"],
    ["a list instead of a map", "- tests", "expected object"],
    ["nothing in it", "", "expected object"],
  ])("is refused when it has %s", (_what, frontMatter, named) => {
    const [problem] = problemsOfText(textWith(frontMatter));

    expect(problem).toMatch(/^boros\/skill-header: Its front matter does not parse: .+\.$/);
    expect(problem).toContain(named);
  });

  it("is refused when its name is not the name of its folder", () => {
    expect(problemsOfText(textWith("name: testing\ndescription: How to write a test."))).toEqual([
      "boros/skill-header: Its name is testing, and its folder is tests.",
    ]);
  });

  it("is refused when its description is only spaces", () => {
    expect(findingsOfText(textWith('name: tests\ndescription: "  "'))).toEqual([
      {
        rule: "boros/skill-header",
        where: PATH,
        problem: "Its description is empty.",
        fix: "Say what the text is for and when to read it: the description is how an agent finds the text.",
      },
    ]);
  });
});

describe("the In short section of a skill text", () => {
  it("holds when the text ends it exactly at the cut of a brief", () => {
    expect(findingsOfText(inShortOfLength(GOOD_FRONT_MATTER, MAX_TEXT_THROUGH_IN_SHORT_CHARS))).toEqual([]);
  });

  it("refuses a text whose In short section ends past the cut of a brief", () => {
    const text = inShortOfLength(GOOD_FRONT_MATTER, MAX_TEXT_THROUGH_IN_SHORT_CHARS + 1);

    expect(findingsOfText(text)).toEqual([
      {
        rule: "boros/skill-short",
        where: PATH,
        problem:
          'From its first character to the end of its "## In short" section it has 1501 characters, and once #2105 lands a brief will join a text from its start and cut it at 1500.',
        fix: "Shorten the front matter, the title or the In short section, and move what does not fit to a later section.",
      },
    ]);
  });

  it("is measured to the end of the text when no section follows it", () => {
    const start = textWith(GOOD_FRONT_MATTER, "# Tests\n\n## In short\n\n");
    const text = `${start}${"a".repeat(MAX_TEXT_THROUGH_IN_SHORT_CHARS - start.length + 1)}`;

    expect(problemsOfText(text)).toEqual([
      'boros/skill-short: From its first character to the end of its "## In short" section it has 1501 characters, and once #2105 lands a brief will join a text from its start and cut it at 1500.',
    ]);
  });

  it("is measured to the next section, not to a deeper heading", () => {
    const start = textWith(GOOD_FRONT_MATTER, "# Tests\n\n## In short\n\nShort.\n### Deeper\n");
    const text = `${start}${"a".repeat(MAX_TEXT_THROUGH_IN_SHORT_CHARS)}\n## Later\n`;

    expect(problemsOfText(text)).toHaveLength(1);
  });

  it("is held by length even in a text given by hand only", () => {
    const text = inShortOfLength(
      `${GOOD_FRONT_MATTER}\nhand-only: true`,
      MAX_TEXT_THROUGH_IN_SHORT_CHARS + 1,
    );

    expect(problemsOfText(text)).toHaveLength(1);
  });

  it.each([
    ["does not say hand-only", GOOD_FRONT_MATTER],
    ["says hand-only: false", `${GOOD_FRONT_MATTER}\nhand-only: false`],
  ])("is required in a text whose front matter %s", (_what, frontMatter) => {
    expect(findingsOfText(textWith(frontMatter, BODY_WITHOUT_IN_SHORT))).toEqual([
      {
        rule: "boros/skill-short",
        where: PATH,
        problem:
          'It has no "## In short" section, and every text that a brief may be given needs one: a brief joins a text from its start.',
        fix: "Write a ## In short section right after the title, or say hand-only: true if no brief is ever given the text.",
      },
    ]);
  });

  it("is not required in a text whose front matter is refused", () => {
    expect(problemsOfText("---\nname: tests\nhand-only: false\n---\n# Tests\n")).toHaveLength(1);
  });

  it("is found only as a heading of its own line", () => {
    const text = textWith(`${GOOD_FRONT_MATTER}\nhand-only: false`, "# Tests\n\nSee ## In short below.\n");

    expect(problemsOfText(text)).toHaveLength(1);
  });
});

describe("the ids of rules that a skill text names", () => {
  it("hold when each is reported by a check or a lint rule", () => {
    const body = "# Tests\n\n## In short\n\n`boros/no-comment`, and boros/no-loose-number.\n";

    expect(findingsOfText(textWith(GOOD_FRONT_MATTER, body))).toEqual([]);
  });

  it("are refused when one is reported by nothing, with its line", () => {
    const body = "# Tests\n\n## In short\n\nThe rule `boros/no-such-rule` holds.\n";

    expect(findingsOfText(textWith(GOOD_FRONT_MATTER, body))).toEqual([
      {
        rule: "boros/skill-rule-id",
        where: `${PATH}:10`,
        problem: "It names boros/no-such-rule, which no check of tools/verify and no lint rule reports.",
        fix: "Write the id as the check or the lint rule reports it, or take the sentence out.",
      },
    ]);
  });

  it.each([
    "`@boros/application/testing`",
    "github.com/owner/boros/issues",
    "packages/boros/x",
    "my.boros/x",
    "myboros/x",
    "my-boros/x",
  ])("leave out a name that is not an id of a rule: %s", (name) => {
    expect(findingsOfText(textWith(GOOD_FRONT_MATTER, `# Tests\n\n## In short\n\n${name}\n`))).toEqual([]);
  });

  it("are read from the literals that the checks report, and not from their tests or helpers", () => {
    expect(
      [
        "tools/verify/src/checks/comments.ts",
        "tools/verify/src/checks/comments.test.ts",
        "tools/verify/src/checks/testing/workflows.ts",
        "tools/verify/src/checks/README.md",
        "tools/mutation/src/cli.ts",
      ].filter(isSourceOfACheck),
    ).toEqual(["tools/verify/src/checks/comments.ts"]);
    expect(
      ruleIdsReportedByChecks([
        { path: "a.ts", text: 'rule: "boros/no-comment",\nconst PREFIX = "boros/";' },
        { path: "b.ts", text: 'import { x } from "@boros/kernel";\nf("boros/doc-path", "boros/" + y);' },
      ]),
    ).toEqual(new Set(["boros/no-comment", "boros/doc-path"]));
  });
});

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

  const SKILL_TEXT = { path: PATH, text: textWith(GOOD_FRONT_MATTER) };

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
