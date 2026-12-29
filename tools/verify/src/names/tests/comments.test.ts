import { afterAll, describe, expect, it } from "vitest";
import { startTypeScriptParser } from "../../typescript-parser.ts";
import { commentFindings } from "../comments.ts";

const parser = startTypeScriptParser();
afterAll(() => parser.stopCompiler());

function linesOfRefusedComments(path: string, text: string): string[] {
  return commentFindings(parser.parseSourceFile(path, text)).map((finding) => finding.where);
}

describe("a comment in swept code", () => {
  it("is refused with its file and line, and with where such a thought goes", () => {
    const text = "const one = 1;\n// the first number\nconst two = 2;\n";

    expect(commentFindings(parser.parseSourceFile("fixture/numbers.ts", text))).toEqual([
      {
        rule: "boros/no-comment",
        where: "fixture/numbers.ts:2",
        problem: "This is a comment, and the code of boros carries none but the kinds a program reads.",
        fix: 'Say it in a name, in a test, in the contract suite of a port or in docs/architecture.md, as .claude/skills/names-not-comments/SKILL.md tells under "Removing a comment".',
      },
    ]);
  });

  it("is refused when it is a block, a documentation block, or at the end of a line of code", () => {
    const text = [
      "/* a block */",
      "const one = 1; // at the end of a line",
      "/**",
      " * A documentation block of three lines.",
      " */",
      "export function countOne(): number {",
      "  return one;",
      "}",
      "",
    ].join("\n");

    expect(linesOfRefusedComments("fixture/kinds.ts", text)).toEqual([
      "fixture/kinds.ts:1",
      "fixture/kinds.ts:2",
      "fixture/kinds.ts:3",
    ]);
  });

  it("is refused in a test file as in any other", () => {
    expect(linesOfRefusedComments("fixture/numbers.test.ts", "// arrange\nconst one = 1;\n")).toEqual([
      "fixture/numbers.test.ts:1",
    ]);
  });
});

describe("what looks like a comment and is none", () => {
  it("is let through inside a text, a template and a regular expression", () => {
    const text = [
      'const address = "http://example.test";',
      "const pattern = /a\\/\\//g;",
      "const template = `// $<address} // $<pattern} //`;",
      "",
    ]
      .join("\n")
      .replaceAll("$<", "${");

    expect(linesOfRefusedComments("fixture/texts.ts", text)).toEqual([]);
  });

  it("is let through as the first line of a script, which names its interpreter", () => {
    expect(
      linesOfRefusedComments("fixture/script.mjs", "#!/usr/bin/env node\nexport const one = 1;\n"),
    ).toEqual([]);
  });
});

describe("a line that says no test can see the code below go wrong", () => {
  it("is let through when it gives a reason", () => {
    const text = "// unobservable: the order of the keys changes no result\nconst one = 1;\n";

    expect(linesOfRefusedComments("fixture/marked.ts", text)).toEqual([]);
  });

  it("is refused when no reason follows it", () => {
    const text = "// unobservable:   \nconst one = 1;\n";

    expect(linesOfRefusedComments("fixture/marked.ts", text)).toEqual(["fixture/marked.ts:1"]);
  });

  it("is refused when it is written as a block", () => {
    const text = "/* unobservable: the order of the keys changes no result */\nconst one = 1;\n";

    expect(linesOfRefusedComments("fixture/marked.ts", text)).toEqual(["fixture/marked.ts:1"]);
  });
});

describe("a line that marks what a lint rule must report", () => {
  it("is let through in a file under lint-rules", () => {
    const text = "export const delay = 250; // expect: boros/no-loose-number\n";

    expect(linesOfRefusedComments("lint-rules/fixtures/anywhere/delay.ts", text)).toEqual([]);
  });

  it("is refused in a file anywhere else", () => {
    const text = "export const delay = 250; // expect: boros/no-loose-number\n";

    expect(linesOfRefusedComments("fixture/delay.ts", text)).toEqual(["fixture/delay.ts:1"]);
  });

  it("is refused under lint-rules when it names no rule", () => {
    const text = "export const delay = 250; // expect: \nexport const wait = delay;\n";

    expect(linesOfRefusedComments("lint-rules/fixtures/anywhere/delay.ts", text)).toEqual([
      "lint-rules/fixtures/anywhere/delay.ts:1",
    ]);
  });

  it("does not let any other comment through under lint-rules", () => {
    const text = "// a number with no name\nexport const delay = 250;\n";

    expect(linesOfRefusedComments("lint-rules/fixtures/anywhere/delay.ts", text)).toEqual([
      "lint-rules/fixtures/anywhere/delay.ts:1",
    ]);
  });
});

describe("a line that marks what a rule of the pattern scanner must find", () => {
  const FIXTURE_OF_PATTERN_RULE = ".github/semgrep/text-run-as-code.ts";

  it.each(["// ruleid: boros.text-run-as-code", "// ok: boros.text-run-as-code"])(
    "is let through as %s in a file of the rules of the scanner",
    (mark) => {
      const text = `${mark}\nexport const ran = eval("1");\n`;

      expect(linesOfRefusedComments(FIXTURE_OF_PATTERN_RULE, text)).toEqual([]);
    },
  );

  it.each(["lint-rules/fixtures/anywhere/ran.ts", ".github/scripts/ran.ts"])("is refused in %s", (path) => {
    const text = '// ruleid: boros.text-run-as-code\nexport const ran = eval("1");\n';

    expect(linesOfRefusedComments(path, text)).toEqual([`${path}:1`]);
  });

  it("is refused in a file of the rules of the scanner when it names no rule", () => {
    const text = '// ok: \nexport const ran = eval("1");\n';

    expect(linesOfRefusedComments(FIXTURE_OF_PATTERN_RULE, text)).toEqual([`${FIXTURE_OF_PATTERN_RULE}:1`]);
  });

  it("does not let any other comment through in a file of the rules of the scanner", () => {
    const text = '// expect: boros/no-loose-number\nexport const ran = eval("1");\n';

    expect(linesOfRefusedComments(FIXTURE_OF_PATTERN_RULE, text)).toEqual([`${FIXTURE_OF_PATTERN_RULE}:1`]);
  });
});

describe("a line that gives the reason held by a test", () => {
  it("is left to the check of such lines, whatever its form", () => {
    const text = '// why: said in a form of its own\n// why: a reason; held by "a test"\nconst one = 1;\n';

    expect(linesOfRefusedComments("fixture/reasons.ts", text)).toEqual([]);
  });

  it("is refused when it is written as a block, which the check of such lines does not read", () => {
    const text = '/* why: a reason; held by "a test" */\nconst one = 1;\n';

    expect(linesOfRefusedComments("fixture/reasons.ts", text)).toEqual(["fixture/reasons.ts:1"]);
  });
});

describe("a comment held only on the lines that a change touches", () => {
  const text = "const one = 1;\n/*\n * a block of three lines\n */\nconst two = 2; // at the end\n";

  function linesOfCommentsRefusedOnLines(linesHeld: readonly number[]): string[] {
    return commentFindings(parser.parseSourceFile("fixture/held.ts", text), new Set(linesHeld)).map(
      (finding) => finding.where,
    );
  }

  it.each([
    [[2], ["fixture/held.ts:2"]],
    [[3], ["fixture/held.ts:2"]],
    [[4], ["fixture/held.ts:2"]],
    [[5], ["fixture/held.ts:5"]],
    [[1], []],
    [[], []],
  ])("on the lines %j is refused at %j", (linesHeld, refusedPlaces) => {
    expect(linesOfCommentsRefusedOnLines(linesHeld)).toEqual(refusedPlaces);
  });
});
