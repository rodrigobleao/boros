import { IssueOrderWeightsSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { OpenIssuesInOrderSchema } from "../issues-order-schema.ts";

const counted = { kind: "defect", size: "small", streamsHarmed: 3, issuesLetGoOn: 2, weeksOpen: 1 };
const points = {
  points: 16,
  ofWork: 8,
  ofStreamsHarmed: 3,
  ofIssuesLetGoOn: 4,
  ofWeeksOpen: 1,
  dividedBy: 1,
  counted,
  inheritedFrom: 5,
};
const page = "https://github.com/acme/shop/issues/1";
const issue = { number: 1, title: "Sell", page, afterNotPlanned: ["#9"], points };
const placed = { ...issue, place: 1, placedBy: "p1" };
const REASONS = [
  { kind: "no_answer_stands" },
  { kind: "no_work_to_do", said: "done" },
  { kind: "no_work_to_do", said: "same_as", sameAs: 2 },
  { kind: "blocked", by: [1, 2] },
  { kind: "blocked_by_unlabelled", by: ["acme/maps#3"] },
  { kind: "in_circle", of: [1, 2] },
  { kind: "files_in_common", stream: "books", files: ["src/books.ts"] },
];
const told = {
  state: { kind: "made" },
  order: [placed],
  keptOut: [{ ...issue, why: REASONS }],
  troubles: ["So."],
  weights: IssueOrderWeightsSchema.parse({}),
};
const without = (whole: object, ...fields: string[]) =>
  Object.fromEntries(Object.entries(whole).filter(([name]) => !fields.includes(name)));

describe("the schema of the order of the issues", () => {
  it.each<[string, object]>([
    ["an order that was made", told],
    ["one that was not asked", { ...told, state: { kind: "not_asked" } }],
    ["one that was not made", { ...told, state: { kind: "not_made", why: "GitHub is away." } }],
    ["the last place by its label", { ...told, order: [{ ...placed, placedBy: "p3" }] }],
    [
      "an issue with neither a page nor a label of place",
      { ...told, order: [without(placed, "page", "placedBy")] },
    ],
    ["points of its own", { ...told, order: [{ ...placed, points: without(points, "inheritedFrom") }] }],
    ["an issue apart with no points", { ...told, keptOut: [{ ...without(issue, "points"), why: REASONS }] }],
    [
      "counts of nothing",
      {
        ...told,
        order: [
          {
            ...placed,
            points: { ...points, counted: { ...counted, streamsHarmed: 0, issuesLetGoOn: 0, weeksOpen: 0 } },
          },
        ],
      },
    ],
  ])("takes %s, and keeps every field of it", (_what, whole) => {
    expect(OpenIssuesInOrderSchema.parse(whole)).toStrictEqual(whole);
  });

  it.each<[string, object]>([
    ["an issue with no number", { order: [{ ...placed, number: 0 }] }],
    ["a part of a place", { order: [{ ...placed, place: 1.5 }] }],
    ["another label of place", { order: [{ ...placed, placedBy: "p2" }] }],
    [
      "a count below zero",
      { order: [{ ...placed, points: { ...points, counted: { ...counted, weeksOpen: -1 } } }] },
    ],
    [
      "a part of a stream",
      { order: [{ ...placed, points: { ...points, counted: { ...counted, streamsHarmed: 0.5 } } }] },
    ],
    ["an order not made that does not say why", { state: { kind: "not_made" } }],
  ])("refuses %s", (_what, wrong) => {
    expect(OpenIssuesInOrderSchema.safeParse({ ...told, ...wrong }).success).toBe(false);
  });
});
