import { describe, expect, it } from "vitest";
import { kindsOfKeysInText } from "./find-keys.ts";
import { withKeysNamed } from "./name-keys.ts";

const KEY_LABEL = "PRIVATE KEY-----";
const BEGIN_LINE = `-----BEGIN RSA ${KEY_LABEL}`;
const END_LINE = `-----END RSA ${KEY_LABEL}`;
const FIRST_BODY_LINE = "MIIEowIBAAKCAQEA7vQ2+k/9Lm".padEnd(64, "bXq4Rt8Wz1Yp0Cd");
const SECOND_BODY_LINE = "Q7mZ2rK9vB4nH3sT6uW8".padEnd(64, "yP1aC5dF0gJ");
const LAST_BODY_LINE = "bXq4Rt8Wz1Yp0Cd===";
const BODY = [FIRST_BODY_LINE, SECOND_BODY_LINE, LAST_BODY_LINE];
const BLOCK = [BEGIN_LINE, ...BODY, END_LINE];
const MARK = "[a key: private key block]";
const PROC_TYPE = "Proc-Type: 4,ENCRYPTED";
const DEK_INFO = "DEK-Info: AES-128-CBC,0123456789ABCDEF";

function namedLines(lines: readonly string[], separator = "\n"): string {
  return withKeysNamed(lines.join(separator));
}

describe("a private key block as programs print one", () => {
  it.each([
    ["with each line indented", BLOCK.map((line) => `    ${line}`), [`    ${MARK}`]],
    ["with each line marked as added by a diff", BLOCK.map((line) => `+ ${line}`), [`+ ${MARK}`]],
    ["with no space after the mark of a diff", BLOCK.map((line) => `+${line}`), [`+${MARK}`]],
    ["with spaces at the end of each line", BLOCK.map((line) => `${line}  `), [`${MARK}  `]],
    [
      "encrypted, with the headers of its first line",
      [BEGIN_LINE, PROC_TYPE, DEK_INFO, "", ...BODY, END_LINE],
      [MARK],
    ],
    [
      "with words between its body and its end line",
      [BEGIN_LINE, FIRST_BODY_LINE, "Expected", END_LINE],
      [MARK],
    ],
    ["on one line", [`${BEGIN_LINE}${FIRST_BODY_LINE}${END_LINE} after`], [`${MARK} after`]],
  ])("is named whole %s", (_, lines, named) => {
    expect(namedLines(lines)).toBe(named.join("\n"));
  });

  it("is named whole inside a document of JSON, whose line ends are written as escapes", () => {
    const printed = JSON.stringify({ private_key: `${BLOCK.join("\n")}\n`, id: 7 });

    expect(withKeysNamed(printed)).toBe(JSON.stringify({ private_key: `${MARK}\n`, id: 7 }));
    expect(withKeysNamed(JSON.stringify({ key: BLOCK.join("\r\n") }))).toBe(JSON.stringify({ key: MARK }));
  });

  it("is named whole when each of its lines is a string of a program, joined to the next", () => {
    const lines = BLOCK.map((line) => `  "${line}\\n" +`);

    expect(namedLines(lines)).toBe(`  "${MARK}\\n" +`);
  });

  it("holds none of its lines, in any of these forms", () => {
    for (const printed of [
      namedLines(BLOCK.map((line) => `    ${line}`)),
      namedLines(BLOCK, "\\n"),
      namedLines(BLOCK.map((line) => `+ ${line}  `)),
    ]) {
      for (const line of BODY) expect(printed).not.toContain(line);
      expect(kindsOfKeysInText(printed)).toEqual([]);
    }
  });
});

describe("the lines after a first line of a block that no end line closes", () => {
  it.each([
    [
      "are kept when they are words, also of one word each",
      [`cannot parse ${BEGIN_LINE}`, "Expected", "undefined", "at line 3"],
      [`cannot parse ${MARK}`, "Expected", "undefined", "at line 3"],
    ],
    ["keep a word at the end of the text", [BEGIN_LINE, "undefined"], [MARK, "undefined"]],
    ["take a piece of a body at the end of the text", [BEGIN_LINE, "MIIEow1"], [MARK]],
    [
      "take a piece of letters at the end of the text after a body",
      [BEGIN_LINE, FIRST_BODY_LINE, "bXqRt"],
      [MARK],
    ],
    [
      "take the headers and the body of an encrypted key",
      ["before", BEGIN_LINE, PROC_TYPE, DEK_INFO, "", FIRST_BODY_LINE, SECOND_BODY_LINE],
      ["before", MARK],
    ],
    [
      "take the headers of an encrypted key that no body follows",
      [BEGIN_LINE, PROC_TYPE, DEK_INFO, "", "see above"],
      [MARK, "", "see above"],
    ],
    [
      "take a line of only spaces after the headers for an empty line",
      [BEGIN_LINE, PROC_TYPE, "  ", FIRST_BODY_LINE],
      [MARK],
    ],
    [
      "take the lines of a body after a first line that ends in spaces",
      [`${BEGIN_LINE}  `, FIRST_BODY_LINE, SECOND_BODY_LINE],
      [MARK],
    ],
    [
      "take a piece of letters at the end of the text after the headers",
      [BEGIN_LINE, PROC_TYPE, DEK_INFO, "", "bXqRt"],
      [MARK],
    ],
    [
      "end at a short line in the middle, and take no full line after it",
      [BEGIN_LINE, FIRST_BODY_LINE, "Expected", SECOND_BODY_LINE, "after this"],
      [MARK, "Expected", SECOND_BODY_LINE, "after this"],
    ],
    [
      "end at an empty line that follows no header",
      [BEGIN_LINE, "", FIRST_BODY_LINE, "after this"],
      [MARK, "", FIRST_BODY_LINE, "after this"],
    ],
    [
      "end at an empty line after the body",
      [BEGIN_LINE, PROC_TYPE, "", FIRST_BODY_LINE, "", SECOND_BODY_LINE],
      [MARK, "", SECOND_BODY_LINE],
    ],
    [
      "end at a header after the body",
      [BEGIN_LINE, FIRST_BODY_LINE, PROC_TYPE, "after this"],
      [MARK, PROC_TYPE, "after this"],
    ],
    [
      "end at a header with more after it",
      [BEGIN_LINE, `${PROC_TYPE} and more`, FIRST_BODY_LINE],
      [MARK, `${PROC_TYPE} and more`, FIRST_BODY_LINE],
    ],
    [
      "end at a header with more before it",
      [BEGIN_LINE, `see ${PROC_TYPE}`, FIRST_BODY_LINE],
      [MARK, `see ${PROC_TYPE}`, FIRST_BODY_LINE],
    ],
    [
      "take a line of 40 characters for a line of a body",
      [BEGIN_LINE, FIRST_BODY_LINE.slice(0, 40), "after this"],
      [MARK, "after this"],
    ],
    [
      "take no line of 39 characters for one",
      [BEGIN_LINE, FIRST_BODY_LINE.slice(0, 39), "after this"],
      [MARK, FIRST_BODY_LINE.slice(0, 39), "after this"],
    ],
    [
      "leave what follows the body on its line",
      [BEGIN_LINE, `  "${FIRST_BODY_LINE}",`, "after this"],
      [`${MARK}",`, "after this"],
    ],
    [
      "are not looked at when the first line goes on with words",
      [`${BEGIN_LINE} and more`, FIRST_BODY_LINE],
      [`${MARK} and more`, FIRST_BODY_LINE],
    ],
  ])("%s", (_, lines, named) => {
    expect(namedLines(lines)).toBe(named.join("\n"));
  });
});

describe("a body and an end line whose first line is not in the text", () => {
  it.each([
    [
      "are named together, from a piece of a line at the start of the text",
      ["k/9LmbXq4Rt8", SECOND_BODY_LINE, LAST_BODY_LINE, END_LINE, "after"],
      [MARK, "after"],
    ],
    ["are named from a short line at the start of the text", ["MIIEow1", END_LINE], [MARK]],
    [
      "are named after a line of words",
      ["the key was", FIRST_BODY_LINE, LAST_BODY_LINE, END_LINE],
      ["the key was", MARK],
    ],
    [
      "are named when a line of words stands between them and a first line",
      [BEGIN_LINE, FIRST_BODY_LINE, "see above", SECOND_BODY_LINE, LAST_BODY_LINE, END_LINE],
      [MARK, "see above", MARK],
    ],
    [
      "are named after a line of dashes",
      ["----------", FIRST_BODY_LINE, LAST_BODY_LINE, END_LINE],
      ["----------", MARK],
    ],
    [
      "take no short line of words before the full lines",
      ["it said", "Expected", FIRST_BODY_LINE, LAST_BODY_LINE, END_LINE],
      ["it said", "Expected", MARK],
    ],
    [
      "take a line of 40 characters for a full line",
      ["the key was", FIRST_BODY_LINE.slice(0, 40), LAST_BODY_LINE, END_LINE],
      ["the key was", MARK],
    ],
    [
      "take no line of 39 characters for one",
      ["the key was", FIRST_BODY_LINE.slice(0, 39), LAST_BODY_LINE, END_LINE],
      ["the key was", FIRST_BODY_LINE.slice(0, 39), LAST_BODY_LINE, END_LINE],
    ],
    [
      "are not named when the end line follows words on its line, also after a body",
      ["the key was", FIRST_BODY_LINE, LAST_BODY_LINE, `see ${END_LINE}`],
      ["the key was", FIRST_BODY_LINE, LAST_BODY_LINE, `see ${END_LINE}`],
    ],
    [
      "are not named with no full line of a body",
      ["it said", "undefined", END_LINE],
      ["it said", "undefined", END_LINE],
    ],
    [
      "are not named when the end line follows words on its line",
      [BEGIN_LINE, FIRST_BODY_LINE, `the end: ${END_LINE}`],
      [MARK, `the end: ${END_LINE}`],
    ],
    [
      "are named after a block that an end line closed",
      [...BLOCK, "between", SECOND_BODY_LINE, LAST_BODY_LINE, END_LINE],
      [MARK, "between", MARK],
    ],
    [
      "are named before a block that an end line closes",
      [SECOND_BODY_LINE, LAST_BODY_LINE, END_LINE, "between", ...BLOCK],
      [MARK, "between", MARK],
    ],
    [
      "stay when the first line says the block is made up",
      [`-----BEGIN EXAMPLE ${KEY_LABEL}`, FIRST_BODY_LINE, LAST_BODY_LINE, END_LINE],
      [`-----BEGIN EXAMPLE ${KEY_LABEL}`, FIRST_BODY_LINE, LAST_BODY_LINE, END_LINE],
    ],
    [
      "stay when the end line says the block is made up",
      [FIRST_BODY_LINE, LAST_BODY_LINE, `-----END EXAMPLE ${KEY_LABEL}`],
      [FIRST_BODY_LINE, LAST_BODY_LINE, `-----END EXAMPLE ${KEY_LABEL}`],
    ],
  ])("%s", (_, lines, named) => {
    expect(namedLines(lines)).toBe(named.join("\n"));
  });
});
