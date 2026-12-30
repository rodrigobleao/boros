import { describe, expect, it } from "vitest";
import { whatQuestionNames } from "../names-in-question.ts";
import type { NamesOfProject } from "../names-of-project.ts";

const names: NamesOfProject = {
  project: ["shop", "acme"],
  repository: ["ledger-core", "initech"],
  streams: ["weekly-prices", "issue-12"],
  files: [
    "src/price-table.ts",
    "src/stockCount.test.ts",
    "bin/test",
    "NOTICE",
    "docs/index.md",
    ".env.local",
    ".price-rules.json",
  ],
  people: ["ana", "joao-lima"],
};

describe("what a question may not name", () => {
  it.each([
    ["How does a shop retry a flaky check?", "a name of the project"],
    ["How would ACME do it?", "a name of the project"],
    ["How is ledger core kept quick?", "a name of its repository"],
    ["How is LedgerCore kept quick?", "a name of its repository"],
    ["Who does it as initech does?", "a name of its repository"],
    ["Why was weekly-prices slow?", "the name of a stream"],
    ["Why were the Weekly Prices slow?", "the name of a stream"],
    ["Is issue_12 usual?", "the name of a stream"],
    ["What would Ana do?", "the name of a person who may ask for work"],
    ["What would João Lima do?", "the name of a person who may ask for work"],
    ["Who splits price-table.ts?", "the name of a file"],
    ["Who splits a price-table?", "the name of a file"],
    ["Who splits src/priceTable, and how?", "the name of a file"],
    ["Who tests stockCount?", "the name of a file"],
    ["Who writes a NOTICE?", "the name of a file"],
    ["Who keeps .env.local out?", "the name of a file"],
    ["Who keeps the price-rules?", "the name of a file"],
    ["Is https://example.com/x right?", "an address"],
    ["Is ftp://files right?", "an address"],
    ["Is someone@example right?", "an address"],
    ["Is example.com right?", "an address"],
    ["Is 10.0.0.12 right?", "an address"],
    ["Is fe80::1 right?", "an address"],
    ["Is fe80:0:1 right?", "an address"],
    ["Is Localhost right?", "an address"],
    ["What is /etc for?", "an address"],
    ["What is ~/notes for?", "an address"],
    ["What is \\\\server for?", "an address"],
    ["What is packages/core/lib for?", "an address"],
  ])("%s holds %s", (question, named) => {
    expect(whatQuestionNames(question, names)).toBe(named);
  });

  it.each([
    "How do teams keep a merge queue short when one check is slow?",
    "How do others price work, e.g. by CI/CD minutes?",
    "What does an analyst count, and at which times?",
    "How do others keep a table of the stock?",
    "Do others give notice of a change?",
    "What is quicker: one queue, or: two?",
  ])("leaves a question that holds none of them, also when a word only begins as one: %s", (question) => {
    expect(whatQuestionNames(question, names)).toBeUndefined();
  });

  it("leaves a question that says the plain word by which a file is named", () => {
    expect(whatQuestionNames("How do others test an index?", names)).toBeUndefined();
  });

  it("passes over a name that has no letter and no digit", () => {
    expect(
      whatQuestionNames("How do others do it?", { ...names, streams: ["-"], files: ["_"] }),
    ).toBeUndefined();
  });
});
