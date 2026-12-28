import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Fetch } from "../../agent/run-fetches.ts";
import {
  fittedInterviewAnswerFrom,
  type GivenInterviewPoint,
  givenInterviewAnswer,
  givenInterviewPoint,
  givenInterviewUnit,
} from "../../testing/interviews.ts";
import { checkInterviewAnswer } from "../interview-checks.ts";
import type { InterviewPoint } from "../interview-fitting.ts";

type GivenSource = GivenInterviewPoint["source"];
type SourceOfPoint = InterviewPoint["source"];

const ADDRESSES = ["https://example.com/a", "https://example.com/b", "http://example.org/c"];
const ADDRESS_NEVER_FETCHED = "https://example.net/never";
const WORDS = ["orders", "are", "kept", "for", "a", "year", "é", "then", "removed", "x"];
const SPACES = [" ", "\n", "\t ", "  ", "\r\n"];
const LEAST_QUOTE_CHARS = 12;
const MOST_QUOTE_CHARS = 200;
const RUNS_THAT_MEET_EVERY_ENDING = { numRuns: 300 };

const ENDINGS_THAT_KEEP_THE_SOURCE = ["kept", "kept, cut to its first characters", "a judgment"];
const EVERY_ENDING = [
  ...ENDINGS_THAT_KEEP_THE_SOURCE,
  "too short",
  "not fetched",
  "not answered",
  "not in the text",
];

function onOneLine(text: string): string {
  return text.split(/\s/).filter(Boolean).join(" ");
}

function isBlank(text: string): boolean {
  return onOneLine(text) === "";
}

function textOfWords(minLength: number, maxLength: number): fc.Arbitrary<string> {
  return fc
    .array(fc.tuple(fc.constantFrom(...WORDS), fc.constantFrom(...SPACES)), { minLength, maxLength })
    .map((pairs) => pairs.map(([word, space]) => `${word}${space}`).join(""));
}

const textOfPage = fc.oneof(
  { weight: 3, arbitrary: textOfWords(1, 16) },
  { weight: 1, arbitrary: textOfWords(60, 90) },
);

const fetch: fc.Arbitrary<Fetch> = fc.oneof(
  fc.record({
    status: fc.constant("answered" as const),
    address: fc.constantFrom(...ADDRESSES),
    text: textOfPage,
  }),
  fc.record({ status: fc.constant("unanswered" as const), address: fc.constantFrom(...ADDRESSES) }),
);

function pieceOf(text: string): fc.Arbitrary<string> {
  const line = onOneLine(text);
  const slice = fc
    .tuple(fc.nat({ max: line.length }), fc.nat({ max: line.length }))
    .map(([one, other]) => line.slice(Math.min(one, other), Math.max(one, other)))
    .filter((piece) => !isBlank(piece));
  return fc.oneof({ weight: 3, arbitrary: slice }, { weight: 1, arbitrary: fc.constant(line) });
}

function sourceOnPage(fetches: readonly Fetch[]): fc.Arbitrary<GivenSource> {
  const anyAddress = fc.constantFrom(...ADDRESSES, ADDRESS_NEVER_FETCHED);
  const anywhere = fc.record({ kind: fc.constant("page" as const), address: anyAddress, quote: textOfPage });
  if (fetches.length === 0) return anywhere;
  const fromAFetch = fc.constantFrom(...fetches).chain((one) =>
    fc.record({
      kind: fc.constant("page" as const),
      address: fc.oneof(
        { weight: 3, arbitrary: fc.constant(one.address) },
        { weight: 1, arbitrary: anyAddress },
      ),
      quote: one.status === "answered" ? pieceOf(one.text) : textOfPage,
    }),
  );
  return fc.oneof({ weight: 3, arbitrary: fromAFetch }, { weight: 1, arbitrary: anywhere });
}

const fetchesAndSources = fc.array(fetch, { maxLength: 6 }).chain((fetches) =>
  fc.record({
    fetches: fc.constant(fetches),
    sources: fc.array(
      fc.oneof(
        { weight: 6, arbitrary: sourceOnPage(fetches) },
        { weight: 1, arbitrary: fc.constant({ kind: "judgment" as const }) },
      ),
      { minLength: 1, maxLength: 12 },
    ),
  }),
);

function sourceFittedOf(given: GivenSource): SourceOfPoint {
  if (given.kind !== "page") return given;
  return { ...given, quote: onOneLine(given.quote).slice(0, MOST_QUOTE_CHARS) };
}

function endingExpectedOf(given: GivenSource, fetches: readonly Fetch[]): string {
  const source = sourceFittedOf(given);
  if (source.kind !== "page") return "a judgment";
  const { address, quote } = source;
  if (quote.length < LEAST_QUOTE_CHARS) return "too short";
  const ofAddress = fetches.filter((one) => one.address === address);
  if (ofAddress.length === 0) return "not fetched";
  const texts = ofAddress.flatMap((one) => (one.status === "answered" ? [onOneLine(one.text)] : []));
  if (texts.length === 0) return "not answered";
  if (!texts.some((text) => text.includes(quote))) return "not in the text";
  return quote === onOneLine(given.kind === "page" ? given.quote : "")
    ? "kept"
    : "kept, cut to its first characters";
}

function checkSourcesAgainstFetches(sources: readonly GivenSource[], fetches: readonly Fetch[]) {
  const decided = sources.map((source) => givenInterviewPoint({ source }));
  const holds = ["b1", ...decided.map((_, index) => `d${index + 1}`)];
  const given = givenInterviewAnswer({ decided, units: [givenInterviewUnit({ holds })] });
  const answer = fittedInterviewAnswerFrom(given);
  const checked = checkInterviewAnswer({ answer, streams: [], files: new Map(), fetches });
  if (checked.kind === "refused") throw new Error(checked.why);
  return answer.decided.map(({ id, source }, index) => ({
    given: sources[index],
    before: source,
    after: checked.answer.decided[index]?.source,
    listed: checked.pointsWithSourceNotFound.includes(id),
  }));
}

function expectPageOnlyWithQuoteFetched(after: SourceOfPoint | undefined, fetches: readonly Fetch[]) {
  if (after?.kind !== "page") return;
  const holding = fetches.filter(
    (one) =>
      one.status === "answered" && one.address === after.address && onOneLine(one.text).includes(after.quote),
  );
  expect(holding).not.toEqual([]);
  expect(after.quote.length).toBeGreaterThanOrEqual(LEAST_QUOTE_CHARS);
}

describe("any source of kind page, after the check", () => {
  it("is still a page only when an answered fetch of its address holds its quote of the least length or more", async () => {
    const endings = new Set<string>();
    await fc.assert(
      fc.property(fetchesAndSources, ({ fetches, sources }) => {
        for (const { given, before, after, listed } of checkSourcesAgainstFetches(sources, fetches)) {
          expectPageOnlyWithQuoteFetched(after, fetches);
          if (given === undefined) throw new Error("A point was lost in the fitting.");
          expect(before).toEqual(sourceFittedOf(given));
          const ending = endingExpectedOf(given, fetches);
          endings.add(ending);
          const stays = ENDINGS_THAT_KEEP_THE_SOURCE.includes(ending);
          expect([after, listed]).toEqual([stays ? before : { kind: "judgment" }, !stays]);
        }
      }),
      RUNS_THAT_MEET_EVERY_ENDING,
    );
    expect(endings).toEqual(new Set(EVERY_ENDING));
  });
});
