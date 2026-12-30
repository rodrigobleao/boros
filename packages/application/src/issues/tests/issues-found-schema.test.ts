import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { worthDoing } from "../../testing/readings-of-issues.ts";
import { IssuesFoundSchema, KINDS_OF_ISSUE_ANSWER_AS_SHOWN } from "../issues-found.ts";

const listed = { open: 0, isWhole: true };
const forge = { kind: "compared", ...listed, standing: 0, waiting: 0 };
const issue = {
  number: 1,
  title: "Sell",
  changedAt: 1,
  answer: { kind: "not_known", why: "So." },
  commit: "a".repeat(40),
  readAt: 1,
  state: "waits",
};
const requestTooLong = { chars: 8_001, limit: 8_000 };
const suggestion = { better: "Sell maps.", why: "They sell." };
const page = "https://github.com/acme/shop/issues/1";

const writeFound = (told: object) => ({
  forge,
  consumed: { days: 7, runs: 0, usage: NO_USAGE },
  issues: [issue],
  ...told,
});
const without = (told: object, field: string) =>
  Object.fromEntries(Object.entries(told).filter(([name]) => name !== field));

describe("the schema of what is told", () => {
  it.each<[string, object]>([
    ["a forge that was not asked", { forge: { kind: "not_asked" } }],
    ["a list that was not read", { forge: { kind: "not_read", why: "GitHub is away." } }],
    ["a list that was not compared", { forge: { kind: "not_compared", ...listed, why: "GitHub is away." } }],
    ["a list that was compared", { forge }],
    ["an issue with neither a page nor a suggestion", { issues: [issue] }],
    ["an issue with both", { issues: [{ ...issue, page, suggestion }] }],
    ["an answer with a request", { issues: [{ ...issue, answer: worthDoing() }] }],
    [
      "an answer that says why it has no request",
      { issues: [{ ...issue, answer: { ...without(worthDoing(), "request"), requestTooLong } }] },
    ],
    ["an answer that stands", { issues: [{ ...issue, state: "stands" }] }],
    ["an answer that was not compared", { issues: [{ ...issue, state: "not_compared" }] }],
  ])("takes %s, and keeps every field of it", (_what, told) => {
    expect(IssuesFoundSchema.parse(writeFound(told))).toStrictEqual(writeFound(told));
  });

  it.each<[string, object]>([
    ["a count below zero", { forge: { ...forge, open: -1 } }],
    ["a part of an issue", { forge: { ...forge, waiting: 0.5 } }],
    ["an issue with no number", { issues: [{ ...issue, number: 0 }] }],
    ["a part of a number", { issues: [{ ...issue, number: 1.5 }] }],
    ["another state", { issues: [{ ...issue, state: "gone" }] }],
    ["a list that was not read and does not say why", { forge: { kind: "not_read" } }],
    ["a list that was not compared and does not say why", { forge: { kind: "not_compared", ...listed } }],
    ["a list that does not say whether it is whole", { forge: without(forge, "isWhole") }],
  ])("refuses %s", (_what, told) => {
    expect(IssuesFoundSchema.safeParse(writeFound(told)).success).toBe(false);
  });
});

describe("the kinds of answer", () => {
  it("are shown in the order in which they ask something of the owner", () => {
    expect(KINDS_OF_ISSUE_ANSWER_AS_SHOWN).toEqual([
      "needs_decision",
      "done",
      "same_as",
      "out_of_date",
      "partly_done",
      "too_large",
      "worth_doing",
      "not_known",
    ]);
  });
});
