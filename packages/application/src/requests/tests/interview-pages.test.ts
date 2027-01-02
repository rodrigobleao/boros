import { describe, expect, it } from "vitest";
import { MAX_RESEARCH_QUOTE_CHARS } from "../../agent/research-answer.ts";
import type { Fetch } from "../../agent/run-fetches.ts";
import { MIN_QUOTE_CHARS } from "../../shared/text.ts";
import {
  fittedInterviewAnswerFrom,
  type GivenInterviewPoint,
  givenInterviewAnswer,
  givenInterviewPoint,
  givenInterviewUnit,
} from "../../testing/interviews.ts";
import { zodSays } from "../../testing/zod-says.ts";
import { InterviewAnswerSchema, MAX_QUOTE_CHARS } from "../interview-answer.ts";
import { checkInterviewAnswer } from "../interview-checks.ts";

type GivenSource = GivenInterviewPoint["source"];

const ADDRESS = "https://example.com/orders";
const OTHER_ADDRESS = "https://example.org/refunds";
const FETCHED_TEXT = "Orders are kept\n  for seven years,\tthen removed.";
const QUOTE = "kept for seven years";
const PAGE = { kind: "page", address: ADDRESS, quote: QUOTE } as const;
const JUDGMENT = { kind: "judgment" } as const;

const ANSWERED: Fetch = { status: "answered", address: ADDRESS, text: FETCHED_TEXT };
const ANSWERED_ELSEWHERE: Fetch = { status: "answered", address: OTHER_ADDRESS, text: FETCHED_TEXT };

function answerWithSources(sources: readonly GivenSource[]) {
  const decided = sources.map((source) => givenInterviewPoint({ source }));
  const holds = ["b1", ...sources.map((_, index) => `d${index + 1}`)];
  return givenInterviewAnswer({ decided, units: [givenInterviewUnit({ holds })] });
}

function checkSources(sources: readonly GivenSource[], fetches?: readonly Fetch[]) {
  const answer = fittedInterviewAnswerFrom(answerWithSources(sources));
  const files = new Map([["src/export.ts", `${"\n".repeat(11)}const SEPARATOR = ",";\n`]]);
  const given = { answer, streams: [], files, ...(fetches === undefined ? {} : { fetches }) };
  const checked = checkInterviewAnswer(given);
  if (checked.kind === "refused") throw new Error(checked.why);
  const shown = checked.answer.decided.map(({ source }) => source);
  return { shown, pointsWithSourceNotFound: checked.pointsWithSourceNotFound };
}

function readSource(source: unknown): unknown {
  const decided = [{ ...givenInterviewPoint(), source }];
  return InterviewAnswerSchema.parse({ ...givenInterviewAnswer(), decided }).decided[0]?.source;
}

function whySourceRefused(source: unknown, field: string): string {
  const decided = [{ ...givenInterviewPoint(), source }];
  return zodSays(InterviewAnswerSchema, { ...givenInterviewAnswer(), decided }, `decided.0.source.${field}`);
}

describe("a source of kind page as it is read", () => {
  it("keeps its address as the model wrote it, and puts its quote on one line", () => {
    const address = " https://example.com/two  spaces";
    expect(readSource({ kind: "page", address, quote: "kept\n  for\tyears " })).toEqual({
      kind: "page",
      address,
      quote: "kept for years",
    });
  });

  it.each(["", " ", "\t \t"])("is refused with a blank address: %j", (address) => {
    expect(whySourceRefused({ ...PAGE, address }, "address")).toBe("the text is blank");
  });

  it.each([`${ADDRESS}\n`, `${ADDRESS}\r\n/more`, `\r${ADDRESS}`])(
    "is refused with an address on more than one line: %j",
    (address) => {
      expect(whySourceRefused({ ...PAGE, address }, "address")).toBe("the text is on more than one line");
    },
  );

  it.each(["address", "quote"])("is refused without its %s", (field) => {
    const read = InterviewAnswerSchema.safeParse({
      ...givenInterviewAnswer(),
      decided: [{ ...givenInterviewPoint(), source: { ...PAGE, [field]: undefined } }],
    });
    expect(read.error?.issues.map(({ path }) => path)).toEqual([["decided", 0, "source", field]]);
  });

  it("is refused with a blank quote", () => {
    expect(whySourceRefused({ ...PAGE, quote: " \n " }, "quote")).toBe("the text is blank");
  });
});

describe("a source of kind page as it is fitted", () => {
  it("keeps a quote at the limit of a quote whole, and of one past it the first characters with no mark", () => {
    const fitted = (quote: string) => {
      const answer = fittedInterviewAnswerFrom(answerWithSources([{ ...PAGE, quote }]));
      return { source: answer.decided[0]?.source, cutFields: answer.cutFields };
    };
    expect(fitted("x".repeat(MAX_QUOTE_CHARS))).toEqual({
      source: { ...PAGE, quote: "x".repeat(MAX_QUOTE_CHARS) },
      cutFields: [],
    });
    expect(fitted(`${"x".repeat(MAX_QUOTE_CHARS)}y`)).toEqual({
      source: { ...PAGE, quote: "x".repeat(MAX_QUOTE_CHARS) },
      cutFields: ["decided.0.source.quote"],
    });
  });

  it("cuts the quote of a source in the project with a mark, as before", () => {
    const code = { kind: "code", path: "src/export.ts", quote: `${"x".repeat(MAX_QUOTE_CHARS)}y` } as const;
    const answer = fittedInterviewAnswerFrom(answerWithSources([code]));
    expect(answer.decided[0]?.source).toEqual({
      ...code,
      quote: `${"x".repeat(MAX_QUOTE_CHARS - " [cut]".length)} [cut]`,
    });
  });

  it("leaves its address whole and as it was written", () => {
    const address = ` https://example.com/${"x".repeat(600)}`;
    const answer = fittedInterviewAnswerFrom(answerWithSources([{ ...PAGE, address }]));
    expect(answer.decided[0]?.source).toEqual({ ...PAGE, address });
    expect(answer.cutFields).toEqual([]);
  });
});

describe("a source of kind page that the fetches show", () => {
  it("is kept when its address was fetched and answered and the fetched text holds its quote", () => {
    const fetches: Fetch[] = [
      { status: "unanswered", address: ADDRESS },
      { status: "answered", address: OTHER_ADDRESS, text: "Refunds are an order of their own." },
      ANSWERED,
    ];
    expect(checkSources([PAGE], fetches)).toEqual({ shown: [PAGE], pointsWithSourceNotFound: [] });
  });

  it("is kept with a quote exactly as long as the least, and not with one just under it", () => {
    const text = "abcdefghijklmnopqrstuvwxyz";
    const fetches: Fetch[] = [{ status: "answered", address: ADDRESS, text }];
    const onIt = { ...PAGE, quote: text.slice(0, MIN_QUOTE_CHARS) };
    expect(checkSources([onIt], fetches)).toEqual({ shown: [onIt], pointsWithSourceNotFound: [] });
    const under = { ...PAGE, quote: text.slice(0, MIN_QUOTE_CHARS - 1) };
    expect(checkSources([under], fetches)).toEqual({ shown: [JUDGMENT], pointsWithSourceNotFound: ["d1"] });
  });

  it("is kept with the first characters of a quote as long as a finding may hold", () => {
    const lines = Array.from({ length: 60 }, (_, index) => `line ${index}`);
    const fetches: Fetch[] = [{ status: "answered", address: ADDRESS, text: lines.join("\n") }];
    const quote = lines.join(" ").slice(0, MAX_RESEARCH_QUOTE_CHARS);
    expect(quote).toHaveLength(MAX_RESEARCH_QUOTE_CHARS);
    expect(checkSources([{ ...PAGE, quote }], fetches)).toEqual({
      shown: [{ ...PAGE, quote: quote.slice(0, MAX_QUOTE_CHARS) }],
      pointsWithSourceNotFound: [],
    });
  });
});

describe("a source of kind page that the fetches do not show", () => {
  it.each<[string, Fetch[] | undefined]>([
    ["no fetch is given", undefined],
    ["no fetch was made", []],
    ["only another address was fetched, though its text holds the quote", [ANSWERED_ELSEWHERE]],
    ["its address was fetched and did not answer", [{ status: "unanswered", address: ADDRESS }]],
    [
      "the text of its fetch does not hold the words",
      [{ status: "answered", address: ADDRESS, text: "Orders are kept for seven months." }],
    ],
    ["the address differs by a slash", [{ ...ANSWERED, address: `${ADDRESS}/` }]],
  ])("becomes a judgment, and its point is named, when %s", (_, fetches) => {
    expect(checkSources([PAGE], fetches)).toEqual({ shown: [JUDGMENT], pointsWithSourceNotFound: ["d1"] });
  });

  it("is named by the id of its point among the other kinds, whose checks are as they were", () => {
    const code = { kind: "code", path: "src/export.ts", line: 12, quote: 'const SEPARATOR = ",";' } as const;
    const notFetched = { ...PAGE, address: OTHER_ADDRESS };
    const missing = { ...code, path: "src/missing.ts" };
    const sources = [code, notFetched, JUDGMENT, PAGE, missing, PAGE];
    expect(checkSources(sources, [ANSWERED])).toEqual({
      shown: [code, JUDGMENT, JUDGMENT, PAGE, JUDGMENT, PAGE],
      pointsWithSourceNotFound: ["d2", "d5"],
    });
  });

  it("says nothing of a code source by the fetches, though a fetch holds its words", () => {
    const code = { kind: "code", path: "src/missing.ts", quote: QUOTE } as const;
    const fetches: Fetch[] = [{ status: "answered", address: ADDRESS, text: QUOTE }];
    expect(checkSources([code], fetches)).toEqual({ shown: [JUDGMENT], pointsWithSourceNotFound: ["d1"] });
  });
});
