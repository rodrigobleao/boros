import { describe, expect, it } from "vitest";
import {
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

  it("is refused when a front matter stands below the first line", () => {
    expect(problemsOfText(`# Tests\n${textWith(GOOD_FRONT_MATTER)}`)).toEqual([
      "boros/skill-header: It does not start with a front matter.",
    ]);
  });

  it("is refused when it is not YAML, with the first line of what the reader of YAML said", () => {
    expect(problemsOfText(textWith("name: [tests\ndescription: x"))).toEqual([
      "boros/skill-header: Its front matter is not YAML: YAMLParseError: Flow sequence in block collection must be sufficiently indented and end with a ] at line 2, column 1:",
    ]);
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
    [
      "a hand-only that is not true or false",
      `${GOOD_FRONT_MATTER}\nhand-only: yes`,
      "hand-only Invalid input: expected boolean, received string",
    ],
    ["no description", "name: tests", "description Invalid input: expected string, received undefined"],
    [
      "two keys wrong, said in one sentence",
      "name: 1",
      "name Invalid input: expected string, received number; description Invalid input: expected string, received undefined",
    ],
    ["a list instead of a map", "- tests", "Invalid input: expected object, received array"],
    ["nothing in it", "", "Invalid input: expected object, received null"],
  ])("is refused when it has %s", (_what, frontMatter, said) => {
    expect(problemsOfText(textWith(frontMatter))).toEqual([
      `boros/skill-header: Its front matter does not parse: ${said}.`,
    ]);
  });

  it("is refused when its name is not the name of its folder", () => {
    expect(findingsOfText(textWith("name: testing\ndescription: How to write a test."))).toEqual([
      {
        rule: "boros/skill-header",
        where: PATH,
        problem: "Its name is testing, and its folder is tests.",
        fix: "Write the name of the folder as the name, or rename the folder.",
      },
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
    const text = textWith(
      `${GOOD_FRONT_MATTER}\nhand-only: false`,
      "# Tests\n\nThe part named ## In short\n",
    );

    expect(problemsOfText(text)).toHaveLength(1);
  });

  it("is found under a heading that ends in spaces, and not under a longer heading", () => {
    expect(findingsOfText(textWith(GOOD_FRONT_MATTER, "# Tests\n\n## In short \t\n\nA body.\n"))).toEqual([]);
    expect(problemsOfText(textWith(GOOD_FRONT_MATTER, "# Tests\n\n## In shortcuts\n\nA body.\n"))).toEqual([
      'boros/skill-short: It has no "## In short" section, and every text that a brief may be given needs one: a brief joins a text from its start.',
    ]);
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
