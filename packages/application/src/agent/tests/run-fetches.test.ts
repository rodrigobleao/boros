import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { RunReportSchema } from "../run-contract.ts";
import { type FetchAsSeen, fitFetchesToReport, MAX_FETCHED_TEXT_CHARS, MAX_FETCHES } from "../run-fetches.ts";

const ending = { kind: "answered", answer: { found: "nothing" } };

function reportWith(fetched: unknown) {
  return RunReportSchema.safeParse({ ending, usage: NO_USAGE, fetched });
}

function pages(count: number): FetchAsSeen[] {
  return Array.from({ length: count }, (_, index) => ({
    status: "answered",
    address: `https://example.com/${index}`,
    text: `page ${index}`,
  }));
}

describe("what a run fetched, in its report", () => {
  it("is left out of a report as before, which parses without it", () => {
    const report = RunReportSchema.parse({ ending, usage: NO_USAGE });
    expect(report).toEqual({ ending, usage: NO_USAGE });
  });

  it("keeps each address in the order of the fetches, whether it answered, and the text of one that did", () => {
    const fetched = [
      { status: "answered", address: "https://example.com/a", text: "The page says so." },
      { status: "unanswered", address: "http://example.org/b" },
    ];
    expect(reportWith(fetched).data?.fetched).toEqual(fetched);
  });

  it("takes a fetched text as long as its limit, and refuses one longer", () => {
    const textOf = (length: number) => [
      { status: "answered", address: "https://example.com/", text: "x".repeat(length) },
    ];
    expect(reportWith(textOf(MAX_FETCHED_TEXT_CHARS)).success).toBe(true);
    expect(reportWith(textOf(MAX_FETCHED_TEXT_CHARS + 1)).success).toBe(false);
  });

  it("takes as many fetches as its limit, and refuses one more", () => {
    expect(reportWith(pages(MAX_FETCHES)).success).toBe(true);
    expect(reportWith(pages(MAX_FETCHES + 1)).success).toBe(false);
  });

  it.each([
    ["an address that is not of the web", { status: "unanswered", address: "file:///etc/passwd" }],
    ["no address", { status: "unanswered" }],
    ["an answer without its text", { status: "answered", address: "https://example.com/" }],
    ["a status that is neither", { status: "maybe", address: "https://example.com/" }],
  ])("refuses a fetch with %s", (_what, fetch) => {
    expect(reportWith([fetch]).success).toBe(false);
  });
});

describe("fitting what a run fetched to its report", () => {
  it("cuts a longer text to its limit, and leaves a text at the limit whole", () => {
    const long = "y".repeat(MAX_FETCHED_TEXT_CHARS + 1);
    const atLimit = "z".repeat(MAX_FETCHED_TEXT_CHARS);
    const fitted = fitFetchesToReport([
      { status: "answered", address: "https://example.com/long", text: long },
      { status: "answered", address: "https://example.com/full", text: atLimit },
    ]);
    expect(fitted).toEqual([
      { status: "answered", address: "https://example.com/long", text: "y".repeat(MAX_FETCHED_TEXT_CHARS) },
      { status: "answered", address: "https://example.com/full", text: atLimit },
    ]);
    expect(reportWith(fitted).success).toBe(true);
  });

  it("keeps the first fetches when there are more than its limit, and all of them at the limit", () => {
    expect(fitFetchesToReport(pages(MAX_FETCHES + 1))).toEqual(pages(MAX_FETCHES));
    expect(fitFetchesToReport(pages(MAX_FETCHES))).toEqual(pages(MAX_FETCHES));
    expect(reportWith(fitFetchesToReport(pages(MAX_FETCHES + 1))).success).toBe(true);
  });

  it("keeps out an address that is not of the web before it counts the first", () => {
    const fitted = fitFetchesToReport([
      { status: "unanswered", address: "ftp://example.com/file" },
      ...pages(MAX_FETCHES),
    ]);
    expect(fitted).toEqual(pages(MAX_FETCHES));
    expect(reportWith(fitted).success).toBe(true);
  });

  it("keeps an unanswered fetch with its address alone", () => {
    expect(fitFetchesToReport([{ status: "unanswered", address: "https://example.com/gone" }])).toEqual([
      { status: "unanswered", address: "https://example.com/gone" },
    ]);
  });
});
