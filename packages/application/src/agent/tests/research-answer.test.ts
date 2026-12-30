import { describe, expect, it } from "vitest";
import { z } from "zod";
import { zodSays } from "../../testing/zod-says.ts";
import {
  fitResearchAnswer,
  MAX_RESEARCH_CLAIM_CHARS,
  MAX_RESEARCH_QUOTE_CHARS,
  RESEARCH_JSON_SCHEMA,
  ResearchAnswerSchema,
  type ResearchFinding,
} from "../research-answer.ts";
import { MAX_FETCHES } from "../run-fetches.ts";

declare global {
  interface ImportMeta {
    glob(
      pattern: string,
      options: { eager: true; import: "default"; query?: string },
    ): Record<string, unknown>;
  }
}

const TEXT_OF_THE_MODULE = import.meta.glob("../research-answer.ts", {
  eager: true,
  import: "default",
  query: "?raw",
});

const PACKAGES_THE_MODULE_MAY_IMPORT = ["zod", "@boros/kernel"];
const WHAT_AN_IMPORT_NAMES = /\b(?:from|import)\s*\(?\s*"([^"]+)"/g;

const CUT_MARK = " [cut]";
const NO_ANSWER = "The research ended without the answer that was asked.";

const EXPECTED_ANSWER = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      description:
        "What the pages that you fetched say of the questions, one finding for each claim. Empty when no page answers. At most 50 findings: of more, the first are kept",
      items: {
        type: "object",
        properties: {
          claim: {
            type: "string",
            description:
              "What the page says that answers a question, in your own words. At most 300 characters",
          },
          address: {
            type: "string",
            description:
              "The address of the page that says it: a page that you fetched in this run, http or https. At most 2000 characters: a finding with any other address is left out",
          },
          quote: {
            type: "string",
            description:
              "The words of the page that show it, copied word for word from the text that the fetch gave you. At most 300 characters: of a longer quote, the first are kept",
          },
        },
        required: ["claim", "address", "quote"],
        additionalProperties: false,
      },
    },
  },
  required: ["findings"],
  additionalProperties: false,
};

function finding(index: number, changed: Partial<ResearchFinding> = {}): ResearchFinding {
  return {
    claim: `The page says claim ${index}`,
    address: `https://example.com/${index}`,
    quote: `the words of page ${index}`,
    ...changed,
  };
}

function findings(count: number): ResearchFinding[] {
  return Array.from({ length: count }, (_, index) => finding(index));
}

function refusalAt(field: string, told: string, given: unknown): string {
  return `${NO_ANSWER} What was wrong: ${told} (${zodSays(ResearchAnswerSchema, given, field)}).`;
}

describe("the answer of a research run as a model is told to hold it", () => {
  it("names every field and says every size", () => {
    expect(RESEARCH_JSON_SCHEMA).toEqual(EXPECTED_ANSWER);
  });
});

describe("fitting the answer of a research run", () => {
  it("keeps a claim and a quote exactly at their limit whole", () => {
    const atLimit = finding(0, {
      claim: "c".repeat(MAX_RESEARCH_CLAIM_CHARS),
      quote: "q".repeat(MAX_RESEARCH_QUOTE_CHARS),
    });
    expect(fitResearchAnswer({ findings: [atLimit] })).toEqual({ kind: "fitted", findings: [atLimit] });
  });

  it("keeps the number of the question that a finding says it answers", () => {
    const answers = finding(0, { question: 2 });
    expect(fitResearchAnswer({ findings: [answers] })).toEqual({ kind: "fitted", findings: [answers] });
  });

  it("cuts a claim one character over its limit with a mark, and a quote to its first characters with none", () => {
    const over = finding(0, {
      claim: "c".repeat(MAX_RESEARCH_CLAIM_CHARS + 1),
      quote: `${"q".repeat(MAX_RESEARCH_QUOTE_CHARS)}r`,
    });
    const cut = finding(0, {
      claim: `${"c".repeat(MAX_RESEARCH_CLAIM_CHARS - CUT_MARK.length)}${CUT_MARK}`,
      quote: "q".repeat(MAX_RESEARCH_QUOTE_CHARS),
    });
    expect(fitResearchAnswer({ findings: [over] })).toEqual({ kind: "fitted", findings: [cut] });
  });

  it("keeps as many findings as a report holds fetches, and the first ones of a longer list", () => {
    const atCap = fitResearchAnswer({ findings: findings(MAX_FETCHES) });
    const overCap = fitResearchAnswer({ findings: findings(MAX_FETCHES + 1) });
    expect(atCap).toEqual({ kind: "fitted", findings: findings(MAX_FETCHES) });
    expect(overCap).toEqual({ kind: "fitted", findings: findings(MAX_FETCHES) });
  });

  it.each([
    ["an address of another protocol", "ftp://example.com/file"],
    ["an address of a file", "file:///etc/passwd"],
    ["no address", ""],
    ["a blank address", " \n "],
    ["words in the place of an address", "the documentation of the vendor"],
    ["an address longer than a place may have", `https://example.com/${"a".repeat(2_000)}`],
  ])("leaves out a finding with %s, and keeps the others in order", (_what, address) => {
    const given = [finding(0), finding(1, { address }), finding(2)];
    expect(fitResearchAnswer({ findings: given })).toEqual({
      kind: "fitted",
      findings: [finding(0), finding(2)],
    });
  });

  it.each([
    ["a blank claim", { claim: " \n " }],
    ["no claim", { claim: "" }],
    ["a blank quote", { quote: "\t" }],
    ["no quote", { quote: "" }],
  ])("leaves out a finding with %s, and keeps the others in order", (_what, changed) => {
    const given = [finding(0), finding(1, changed), finding(2)];
    expect(fitResearchAnswer({ findings: given })).toEqual({
      kind: "fitted",
      findings: [finding(0), finding(2)],
    });
  });

  it("leaves out what it does not keep before it counts the first", () => {
    const given = [finding(0, { address: "ftp://example.com/file" }), ...findings(MAX_FETCHES)];
    expect(fitResearchAnswer({ findings: given })).toEqual({
      kind: "fitted",
      findings: findings(MAX_FETCHES),
    });
  });

  it("has every text on one line, and nothing of a finding but its three texts", () => {
    const given = {
      claim: "\n The page says\r\n\tthat it  is so. \n",
      address: " https://example.com/a\n",
      quote: "it is\n  so",
      rank: 1,
    };
    expect(fitResearchAnswer({ findings: [given], confidence: "high" })).toEqual({
      kind: "fitted",
      findings: [
        { claim: "The page says that it is so.", address: "https://example.com/a", quote: "it is so" },
      ],
    });
  });

  it("cuts a quote to its limit after it is put on one line", () => {
    const words = "q".repeat(MAX_RESEARCH_QUOTE_CHARS - 1);
    const given = finding(0, { quote: `\n\n${words}\n\nrest` });
    expect(fitResearchAnswer({ findings: [given] })).toEqual({
      kind: "fitted",
      findings: [finding(0, { quote: `${words} ` })],
    });
  });

  it("fits an answer with no finding to none", () => {
    expect(fitResearchAnswer({ findings: [] })).toEqual({ kind: "fitted", findings: [] });
  });

  it("refuses an answer with no list of findings", () => {
    const given = { found: "nothing" };
    expect(fitResearchAnswer(given)).toEqual({
      kind: "refused",
      why: refusalAt("findings", "findings", given),
    });
  });

  it.each([
    ["that is not an object", null, "", "the answer as a whole"],
    ["whose findings are not a list", { findings: "none" }, "findings", "findings"],
    ["with a finding that is not an object", { findings: ["a claim"] }, "findings.0", "findings.0"],
    [
      "with a finding without its quote",
      { findings: [{ claim: "a", address: "https://example.com/" }] },
      "findings.0.quote",
      "findings.0.quote",
    ],
    [
      "with a claim that is not a text",
      { findings: [finding(0), { ...finding(1), claim: 3 }] },
      "findings.1.claim",
      "findings.1.claim",
    ],
    [
      "with an address that is not a text",
      { findings: [{ ...finding(0), address: null }] },
      "findings.0.address",
      "findings.0.address",
    ],
  ])("refuses an answer %s", (_what, given, field, told) => {
    expect(fitResearchAnswer(given)).toEqual({ kind: "refused", why: refusalAt(field, told, given) });
  });
});

describe("the module that fits the answer of a research run", () => {
  it("imports no port, nothing of the tests, and no package but zod and the kernel", () => {
    const text = z.string().parse(TEXT_OF_THE_MODULE["../research-answer.ts"]);
    const imported = [...text.matchAll(WHAT_AN_IMPORT_NAMES)].flatMap(([, named]) => named ?? []);
    const packages = imported.filter((named) => !named.startsWith("."));
    const ownFiles = imported.filter((named) => named.startsWith("."));
    expect(imported).toContain("zod");
    expect(imported).toContain("./run-fetches.ts");
    expect(packages.filter((named) => !PACKAGES_THE_MODULE_MAY_IMPORT.includes(named))).toEqual([]);
    expect(ownFiles.filter((named) => named === "../ports.ts" || named.startsWith("../testing/"))).toEqual(
      [],
    );
  });
});
