import { afterAll, describe, expect, it } from "vitest";
import { startTypeScriptParser } from "../../typescript-parser.ts";
import { suppressionFindings } from "../suppressions.ts";

const parser = startTypeScriptParser();
afterAll(() => parser.stopCompiler());

function refusedLinesWithWords(path: string, text: string): string[] {
  return suppressionFindings(parser.parseSourceFile(path, text)).map(
    (finding) => `${finding.where} ${finding.problem}`,
  );
}

describe("a line that turns a check off", () => {
  it("is refused with its file and line, the words that turn the check off, and what to do instead", () => {
    const text = "const one = 1;\n// @ts-expect-error A text is not a number.\nconst two: number = 'two';\n";

    expect(suppressionFindings(parser.parseSourceFile("fixture/types.test.ts", text))).toEqual([
      {
        rule: "boros/no-suppression",
        where: "fixture/types.test.ts:2",
        problem: "This line turns a check off: @ts-expect-error.",
        fix: "Make the code pass the check. To show that one type is not accepted where another is expected, use expectTypeOf from vitest, which the type check reads. When the check is wrong, change the check in a change of its own.",
      },
    ]);
  });

  it("is refused for each tool that reads such words: the compiler, the linters, the coverage, the mutation tools", () => {
    const text = [
      "// @ts-ignore",
      "// @ts-expect-error",
      "// @ts-nocheck",
      "// biome-ignore lint/style/noNonNullAssertion: it is there",
      "// eslint-disable-next-line no-console",
      "// oxlint-disable-next-line no-console",
      "/* v8 ignore next */",
      "/* c8 ignore next */",
      "/* istanbul ignore next */",
      "// Stryker disable next-line all",
      "export const one = 1;",
      "",
    ].join("\n");

    expect(refusedLinesWithWords("fixture/all.ts", text)).toEqual([
      "fixture/all.ts:1 This line turns a check off: @ts-ignore.",
      "fixture/all.ts:2 This line turns a check off: @ts-expect-error.",
      "fixture/all.ts:3 This line turns a check off: @ts-nocheck.",
      "fixture/all.ts:4 This line turns a check off: biome-ignore.",
      "fixture/all.ts:5 This line turns a check off: eslint-disable.",
      "fixture/all.ts:6 This line turns a check off: oxlint-disable.",
      "fixture/all.ts:7 This line turns a check off: v8 ignore.",
      "fixture/all.ts:8 This line turns a check off: c8 ignore.",
      "fixture/all.ts:9 This line turns a check off: istanbul ignore.",
      "fixture/all.ts:10 This line turns a check off: Stryker disable.",
    ]);
  });

  it("is refused at the end of a line of code, in a documentation block, and in a fixture of a lint rule", () => {
    const text = [
      "export const one = 1; // biome-ignore lint/style/useNamingConvention: a name of the forge",
      "/**",
      " * @ts-ignore",
      " */",
      "export const two = 2;",
      "",
    ].join("\n");

    expect(refusedLinesWithWords("lint-rules/fixtures/anywhere/both.ts", text)).toEqual([
      "lint-rules/fixtures/anywhere/both.ts:1 This line turns a check off: biome-ignore.",
      "lint-rules/fixtures/anywhere/both.ts:2 This line turns a check off: @ts-ignore.",
    ]);
  });
});

describe("what does not turn a check off", () => {
  it("is let through: a comment of other words, and the lines that the mutation gate and the fixtures read", () => {
    const text = [
      "// the first number",
      "// unobservable: the order of the keys changes no result",
      "export const delay = 250; // expect: boros/no-loose-number",
      "",
    ].join("\n");

    expect(refusedLinesWithWords("lint-rules/fixtures/anywhere/delay.ts", text)).toEqual([]);
  });

  it("is let through when the words are inside a text, a template or a regular expression", () => {
    const text = [
      'const pragma = "// @ts-ignore";',
      "const template = `/* biome-ignore $<pragma} */`;",
      "const pattern = /\\/\\/ eslint-disable/;",
      "",
    ]
      .join("\n")
      .replaceAll("$<", "${");

    expect(refusedLinesWithWords("fixture/texts.ts", text)).toEqual([]);
  });
});
