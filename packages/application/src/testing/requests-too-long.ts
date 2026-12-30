import { MAX_OWN_REQUEST_CHARS } from "@boros/kernel";
import { TEST_POLICY } from "./fakes.ts";
import { answerTwice, issuesUnderReading, START_OF_READINGS, worthDoing } from "./readings-of-issues.ts";

export const ROUND = `propose-issues-${START_OF_READINGS}`;
export const BOTH_RUNS = [`${ROUND}-1`, `${ROUND}-again`];
export const REFERENCE = "\n\nRefs #1";
export const TOO_LONG = "x".repeat(MAX_OWN_REQUEST_CHARS + 1);
export const CHARS_OF_FIRST = 8_010;
export const LONGEST_THAT_FITS = "y".repeat(MAX_OWN_REQUEST_CHARS - REFERENCE.length);
export const SHORTER = "Sell each book at its price, and test it.";

export const requests = (written: Readonly<Record<number, unknown>>) => ({
  issues: Object.entries(written).map(([number, request]) => ({ number: Number(number), request })),
});

export const withoutRequest = (chars = CHARS_OF_FIRST) => {
  const { request: _request, ...rest } = worthDoing();
  return { ...rest, requestTooLong: { chars, limit: 8_000 } };
};

export function firstIssueTooLong(second: unknown, policy = TEST_POLICY) {
  const under = issuesUnderReading({ issues: 1, policy });
  answerTwice(under, { 1: worthDoing({ request: TOO_LONG }) }, () => second);
  const runs = () => under.asked().map(({ run }) => run.id);
  return { ...under, runs };
}
