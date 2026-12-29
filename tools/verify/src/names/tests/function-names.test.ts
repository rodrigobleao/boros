import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { startTypeScriptParser } from "../../typescript-parser.ts";
import {
  functionNameFindings,
  MAX_FUNCTION_NAME_WORDS,
  ONE_WORD_NAMES_OF_THE_VOCABULARY,
} from "../function-names.ts";

const GLOSSARY_PATH = join(import.meta.dirname, "..", "..", "..", "..", "..", "docs", "glossary.md");
const HEADING_OF_TERM = /^## (\S+)$/;

const parser = startTypeScriptParser();
afterAll(() => parser.stopCompiler());

const WORDS_THAT_SAY_NOTHING_ALONE = [
  "handle",
  "process",
  "do",
  "run",
  "get",
  "set",
  "check",
  "data",
  "info",
  "item",
  "value",
  "result",
  "util",
  "helper",
  "manager",
];

const SHORT_FORMS_OF_WORDS = [
  "cfg",
  "ctx",
  "err",
  "msg",
  "req",
  "res",
  "tmp",
  "val",
  "idx",
  "len",
  "num",
  "str",
  "obj",
  "arr",
  "fn",
  "cb",
  "param",
  "params",
  "arg",
  "args",
  "env",
  "dir",
  "src",
  "dst",
  "prev",
  "curr",
  "init",
  "impl",
  "utils",
];

function nameRulesRefusedIn(text: string): string[] {
  return functionNameFindings(parser.parseSourceFile("fixture/gate.ts", text)).map(
    (finding) => `${finding.rule} at ${finding.where}`,
  );
}

function startWithCapital(word: string): string {
  return `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`;
}

describe("a function name that says nothing", () => {
  it("is refused, and the refusal says what a name must say", () => {
    const text = "export function handle(request: string): string {\n  return request;\n}\n";

    expect(functionNameFindings(parser.parseSourceFile("fixture/gate.ts", text))).toEqual([
      {
        rule: "boros/function-name-says-nothing",
        where: "fixture/gate.ts:1",
        problem: "The function name handle says nothing of what is done, or to what.",
        fix: 'Name the action and its object, as .claude/skills/names-not-comments/SKILL.md tells under "Naming a function".',
      },
    ]);
  });

  it.each(WORDS_THAT_SAY_NOTHING_ALONE)("is refused when the whole name is %s", (word) => {
    expect(nameRulesRefusedIn(`const gate = {\n  ${word}() {},\n};\n`)).toEqual([
      "boros/function-name-says-nothing at fixture/gate.ts:2",
    ]);
  });

  it("is let through when such a word is one of several that say what is done", () => {
    const text = "function checkTrunkIsAncestor() {}\nfunction readResultOfGate() {}\n";

    expect(nameRulesRefusedIn(text)).toEqual([]);
  });
});

describe("a function name with a short form of a word", () => {
  it("is refused, and the refusal names every short form in it", () => {
    const text = "const one = 1;\nfunction readCfgFromEnv() {}\n";

    expect(functionNameFindings(parser.parseSourceFile("fixture/gate.ts", text))).toEqual([
      {
        rule: "boros/function-name-short-form",
        where: "fixture/gate.ts:2",
        problem: "The function name readCfgFromEnv holds the short form cfg, env.",
        fix: "Write the whole word: the only short forms are id, url, api, http, json and sql.",
      },
    ]);
  });

  it.each(SHORT_FORMS_OF_WORDS)("is refused when one of its words is %s", (shortForm) => {
    expect(nameRulesRefusedIn(`function read${startWithCapital(shortForm)}Now() {}\n`)).toEqual([
      "boros/function-name-short-form at fixture/gate.ts:1",
    ]);
  });

  it("is refused when the short form is written in capitals", () => {
    expect(nameRulesRefusedIn("function readCTXNow() {}\n")).toEqual([
      "boros/function-name-short-form at fixture/gate.ts:1",
    ]);
  });

  it("is let through with the short forms that everyone reads, and with a word that only starts like one", () => {
    const text = [
      "function readSqlByIdOrUrl() {}",
      "function parseJsonOfHttpApi() {}",
      "function initialDirectoryOfArguments() {}",
      "",
    ].join("\n");

    expect(nameRulesRefusedIn(text)).toEqual([]);
  });
});

describe("a function name of many words", () => {
  it("is let through with as many words as the limit, a run of capitals counting as one", () => {
    const text = "function openWorkspaceForRunOfStream() {}\nfunction readURLOfHTTPServerNow() {}\n";

    expect(nameRulesRefusedIn(text)).toEqual([]);
  });

  it("is refused with one word more, and the refusal counts the words", () => {
    const text = "function openWorkspaceForRunOfParkedStream() {}\n";

    expect(functionNameFindings(parser.parseSourceFile("fixture/gate.ts", text))).toEqual([
      {
        rule: "boros/function-name-length",
        where: "fixture/gate.ts:1",
        problem: "The function name openWorkspaceForRunOfParkedStream has 7 words, and the limit is 6.",
        fix: "A name that needs more words names a function that does more than one thing: split the function, then name the parts.",
      },
    ]);
  });

  it("holds the limit at six words", () => {
    expect(MAX_FUNCTION_NAME_WORDS).toBe(6);
  });
});

describe("the declarations whose names are held", () => {
  it("are functions, methods, and names bound to an arrow or to a function expression", () => {
    const text = [
      "function get() {}",
      "class Gate {",
      "  run() {}",
      "}",
      "const check = () => 1;",
      "const process = function () {};",
      "let handle = async () => {};",
      "function openGate() {",
      "  const helper = () => 2;",
      "  return helper;",
      "}",
      "",
    ].join("\n");

    expect(nameRulesRefusedIn(text)).toEqual([
      "boros/function-name-says-nothing at fixture/gate.ts:1",
      "boros/function-name-says-nothing at fixture/gate.ts:3",
      "boros/function-name-says-nothing at fixture/gate.ts:5",
      "boros/function-name-says-nothing at fixture/gate.ts:6",
      "boros/function-name-says-nothing at fixture/gate.ts:7",
      "boros/function-name-says-nothing at fixture/gate.ts:9",
    ]);
  });
});

describe("the names that are left alone", () => {
  it("are the names of values, of fields, of types and of what is only called", () => {
    const text = [
      "const data = 1;",
      "let result: number;",
      "const holder = { value: 2, item: data };",
      "type Info = { get: () => number };",
      "const gate = {",
      '  "get"() {},',
      "  [data]() {},",
      "};",
      "class Store {",
      "  #set() {}",
      "  check = 1;",
      "}",
      "run(holder);",
      "export default function () {}",
      "",
    ].join("\n");

    expect(nameRulesRefusedIn(text)).toEqual([]);
  });
});

describe("a parameter named for no thing", () => {
  it("is refused, and the refusal asks for the noun", () => {
    const text = "function lineOfPosition(text: string, at: number): string {\n  return text.slice(at);\n}\n";

    expect(functionNameFindings(parser.parseSourceFile("fixture/gate.ts", text))).toEqual([
      {
        rule: "boros/parameter-name",
        where: "fixture/gate.ts:1",
        problem: "The parameter name at is a missing noun.",
        fix: "Name the parameter for the thing it holds.",
      },
    ]);
  });

  it.each(["at", "of", "it", "the"])(
    "is refused when it is named %s, in a function with no name too",
    (name) => {
      expect(nameRulesRefusedIn(`const one = 1;\n[one].map((${name}) => ${name});\n`)).toEqual([
        "boros/parameter-name at fixture/gate.ts:2",
      ]);
    },
  );

  it("is let through with any other name, and when it is taken apart into its fields", () => {
    const text = "function openGate(path: string, { at, of }: Place, [it]: string[]) {}\n";

    expect(nameRulesRefusedIn(text)).toEqual([]);
  });
});

describe("a function name of one word", () => {
  it("is refused in a source file, and the refusal says what a name must say", () => {
    const text = "export function clip(text: string): string {\n  return text;\n}\n";

    expect(functionNameFindings(parser.parseSourceFile("fixture/gate.ts", text))).toEqual([
      {
        rule: "boros/function-name-one-word",
        where: "fixture/gate.ts:1",
        problem: "The function name clip is one word, so it does not say both what is done and to what.",
        fix: 'Name the action and its object, as .claude/skills/names-not-comments/SKILL.md tells under "Naming a function". One word is a name only for a term of docs/glossary.md.',
      },
    ]);
  });

  it("is refused for a name bound to an arrow, and a run of capitals is one word", () => {
    expect(
      nameRulesRefusedIn("const latest = () => 1;\nconst shown = function () {};\nfunction HTTP() {}\n"),
    ).toEqual([
      "boros/function-name-one-word at fixture/gate.ts:1",
      "boros/function-name-one-word at fixture/gate.ts:2",
      "boros/function-name-one-word at fixture/gate.ts:3",
    ]);
  });

  it("is refused once, as saying nothing, when the word is one that says nothing", () => {
    expect(nameRulesRefusedIn("function handle() {}\n")).toEqual([
      "boros/function-name-says-nothing at fixture/gate.ts:1",
    ]);
  });

  it("is let through for a term of the glossary, for a method, and in tests, contract suites and lint fixtures", () => {
    const text = "function stream() {}\nclass Gate {\n  open() {}\n}\n";
    const oneWord = "function clip() {}\n";

    expect(nameRulesRefusedIn(text)).toEqual([]);
    for (const path of ["fixture/gate.test.ts", "fixture/testing/gate.ts", "lint-rules/fixtures/gate.ts"]) {
      expect(functionNameFindings(parser.parseSourceFile(path, oneWord))).toEqual([]);
    }
  });

  it("is let through for exactly the terms of the glossary of one word that say something", () => {
    const termsOfOneWord = readFileSync(GLOSSARY_PATH, "utf8")
      .split("\n")
      .flatMap((line) => HEADING_OF_TERM.exec(line)?.[1]?.toLowerCase() ?? [])
      .filter((term) => !WORDS_THAT_SAY_NOTHING_ALONE.includes(term));

    expect([...ONE_WORD_NAMES_OF_THE_VOCABULARY].sort()).toEqual(termsOfOneWord.sort());
  });
});
