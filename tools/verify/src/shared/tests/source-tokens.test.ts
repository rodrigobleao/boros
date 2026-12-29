import { SyntaxKind } from "typescript/ast";
import { afterAll, describe, expect, it } from "vitest";
import { startTypeScriptParser } from "../../typescript-parser.ts";
import { isCommentToken, lineOfPosition, scanTokensKeepingComments } from "../source-tokens.ts";

const parser = startTypeScriptParser();
afterAll(() => parser.stopCompiler());

function kindsAndTextsOfTokens(text: string): [SyntaxKind, string][] {
  return scanTokensKeepingComments(parser.parseSourceFile("fixture/tokens.ts", text)).map((token) => [
    token.kind,
    text.slice(token.start, token.end),
  ]);
}

function writeTemplateSource(sourceWithAngleForOpeningBrace: string): string {
  return sourceWithAngleForOpeningBrace.replaceAll("$<", "${");
}

describe("the tokens of a source file", () => {
  it("leave out the spaces, and keep the line breaks and both kinds of comment", () => {
    expect(kindsAndTextsOfTokens("// first\nconst one = 1; /* second */\n")).toEqual([
      [SyntaxKind.SingleLineCommentTrivia, "// first"],
      [SyntaxKind.NewLineTrivia, "\n"],
      [SyntaxKind.ConstKeyword, "const"],
      [SyntaxKind.Identifier, "one"],
      [SyntaxKind.EqualsToken, "="],
      [SyntaxKind.NumericLiteral, "1"],
      [SyntaxKind.SemicolonToken, ";"],
      [SyntaxKind.MultiLineCommentTrivia, "/* second */"],
      [SyntaxKind.NewLineTrivia, "\n"],
    ]);
  });

  it("read two slashes inside a text between quotes as part of the text", () => {
    expect(kindsAndTextsOfTokens('"http://example.test";')).toEqual([
      [SyntaxKind.StringLiteral, '"http://example.test"'],
      [SyntaxKind.SemicolonToken, ";"],
    ]);
  });

  it("read a regular expression that holds two slashes as one token, and go on after it", () => {
    expect(kindsAndTextsOfTokens("const pattern = /a\\/\\//g; // after\n")).toEqual([
      [SyntaxKind.ConstKeyword, "const"],
      [SyntaxKind.Identifier, "pattern"],
      [SyntaxKind.EqualsToken, "="],
      [SyntaxKind.RegularExpressionLiteral, "/a\\/\\//g"],
      [SyntaxKind.SemicolonToken, ";"],
      [SyntaxKind.SingleLineCommentTrivia, "// after"],
      [SyntaxKind.NewLineTrivia, "\n"],
    ]);
  });
});

describe("the tokens of a template", () => {
  it("read two slashes after a value of a template as part of the template, in the middle and at the end", () => {
    const template = writeTemplateSource("`head $<1} // middle $<2} // tail`");

    expect(kindsAndTextsOfTokens(`${template}; // after\n`)).toEqual([
      [SyntaxKind.TemplateHead, "`head ${"],
      [SyntaxKind.NumericLiteral, "1"],
      [SyntaxKind.TemplateMiddle, "} // middle ${"],
      [SyntaxKind.NumericLiteral, "2"],
      [SyntaxKind.TemplateTail, "} // tail`"],
      [SyntaxKind.SemicolonToken, ";"],
      [SyntaxKind.SingleLineCommentTrivia, "// after"],
      [SyntaxKind.NewLineTrivia, "\n"],
    ]);
  });

  it("read a template inside a value of another template, each to its own end", () => {
    const template = writeTemplateSource("`outer $<`inner $<1} // inner tail`} // outer tail`");

    expect(kindsAndTextsOfTokens(template)).toEqual([
      [SyntaxKind.TemplateHead, "`outer ${"],
      [SyntaxKind.TemplateHead, "`inner ${"],
      [SyntaxKind.NumericLiteral, "1"],
      [SyntaxKind.TemplateTail, "} // inner tail`"],
      [SyntaxKind.TemplateTail, "} // outer tail`"],
    ]);
  });

  it("read a comment inside a value of a template as a comment", () => {
    const template = writeTemplateSource("`head $<1 /* inside */} tail`");

    expect(kindsAndTextsOfTokens(template)).toEqual([
      [SyntaxKind.TemplateHead, "`head ${"],
      [SyntaxKind.NumericLiteral, "1"],
      [SyntaxKind.MultiLineCommentTrivia, "/* inside */"],
      [SyntaxKind.TemplateTail, "} tail`"],
    ]);
  });
});

describe("a comment token", () => {
  it("is a line comment or a block comment, and no other token", () => {
    const kindsThatAreComments = [
      SyntaxKind.SingleLineCommentTrivia,
      SyntaxKind.MultiLineCommentTrivia,
      SyntaxKind.NewLineTrivia,
      SyntaxKind.StringLiteral,
    ].filter((kind) => isCommentToken({ kind, start: 0, end: 1 }));

    expect(kindsThatAreComments).toEqual([
      SyntaxKind.SingleLineCommentTrivia,
      SyntaxKind.MultiLineCommentTrivia,
    ]);
  });
});

describe("the line of a position", () => {
  it("is counted from one, and grows after each line break before the position", () => {
    const text = "first\nsecond\nthird\n";

    expect([0, 5, 6, 13].map((position) => lineOfPosition(text, position))).toEqual([1, 1, 2, 3]);
  });
});
