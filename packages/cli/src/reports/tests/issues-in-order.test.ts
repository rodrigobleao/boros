import { type OpenIssuesInOrder, OpenIssuesInOrderSchema } from "@boros/application";
import { IssueOrderWeightsSchema, MAX_SUMMARY_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { listLinesOfIssuesInOrder } from "../issues-in-order.ts";

const NOTHING_WAS_STARTED = "Nothing was started from this order: the owner looks at it first.";
const NUMBERS_USED = [
  "the numbers used, which are issueOrder in the policy:",
  "  work: flaw of security 8, defect seen 8, defect never seen 4, improvement 3, clean-up 1",
  "  each stream harmed: 1, up to 5",
  "  each issue that it lets go on: 2, up to 6",
  "  each week open: 1, up to 3",
  "  the sum is divided by: small 1, medium 1.5, large 2",
  "  a file in common counts for nothing when more than 0.33 of the last 50 changes of the trunk touched it",
];

type PointsShown = OpenIssuesInOrder["order"][number]["points"];

const NOTHING_COUNTED = { streamsHarmed: 0, issuesLetGoOn: 0, weeksOpen: 0 };

type PointsTold = Partial<Omit<PointsShown, "counted">> & { counted?: Partial<PointsShown["counted"]> };

function pointsWith({ counted = {}, ...told }: PointsTold = {}): object {
  return {
    points: 3,
    ofWork: 3,
    ofStreamsHarmed: 0,
    ofIssuesLetGoOn: 0,
    ofWeeksOpen: 0,
    dividedBy: 1,
    counted: { kind: "improvement", size: "small", ...NOTHING_COUNTED, ...counted },
    ...told,
  };
}

const issue = (told: object = {}) => ({ number: 4, title: "Sell books", afterNotPlanned: [], ...told });
const placed = (told: object = {}) => issue({ place: 1, points: pointsWith(), ...told });

const tell = (told: object = {}): OpenIssuesInOrder =>
  OpenIssuesInOrderSchema.parse({
    state: { kind: "made" },
    order: [],
    keptOut: [],
    troubles: [],
    weights: IssueOrderWeightsSchema.parse({}),
    ...told,
  });

const show = (told: object = {}) => listLinesOfIssuesInOrder(tell(told));
const showBeforeNumbers = (told: object) =>
  show(told).slice(1, -(NUMBERS_USED.length + [NOTHING_WAS_STARTED].length));
const lineOfParts = (points: object, told: object = {}) =>
  showBeforeNumbers({ order: [placed({ points, ...told })] })[1];

describe("the issues that may be taken", () => {
  it("are shown the first first, each with its place, number, title, points and the parts of the sum", () => {
    const counted = { kind: "defect", streamsHarmed: 3, issuesLetGoOn: 2 } as const;
    const first = pointsWith({ points: 15, ofWork: 8, ofStreamsHarmed: 3, ofIssuesLetGoOn: 4, counted });
    const order = [placed({ points: first }), placed({ place: 2, number: 1, title: "Sell maps" })];
    expect(show({ order })).toEqual([
      "2 issues may be taken, the first first; 0 may not",
      "1. #4  Sell books  15 points",
      "    8 defect seen, +3 harmed 3 streams, +4 lets 2 go on, small",
      "2. #1  Sell maps  3 points",
      "    3 improvement, small",
      NOTHING_WAS_STARTED,
      ...NUMBERS_USED,
    ]);
  });

  it.each<[string, PointsTold, string]>([
    ["a flaw of security", { ofWork: 8, counted: { kind: "security_flaw" } }, "8 flaw of security, small"],
    [
      "a defect that was never seen",
      { ofWork: 4, counted: { kind: "defect" } },
      "4 defect never seen, small",
    ],
    ["a clean-up", { ofWork: 1, counted: { kind: "clean_up" } }, "1 clean-up, small"],
    [
      "one stream and one week",
      { ofStreamsHarmed: 1, ofWeeksOpen: 1, counted: { streamsHarmed: 1, weeksOpen: 1 } },
      "3 improvement, +1 harmed 1 stream, +1 open for 1 week, small",
    ],
    [
      "more than counts",
      { ofStreamsHarmed: 5, ofWeeksOpen: 3, counted: { streamsHarmed: 9, weeksOpen: 12 } },
      "3 improvement, +5 harmed 9 streams, +3 open for 12 weeks, small",
    ],
    ["medium work", { dividedBy: 1.5, counted: { size: "medium" } }, "3 improvement, medium, divided by 1.5"],
    ["large work", { dividedBy: 2, counted: { size: "large" } }, "3 improvement, large, divided by 2"],
    [
      "one that blocks a better one",
      { points: 8, inheritedFrom: 7 },
      "3 improvement, small, raised to the points of #7, which waits for it",
    ],
  ])("say in words what gave the points: %s", (_what, told, words) => {
    expect(lineOfParts(pointsWith(told))).toBe(`    ${words}`);
  });

  it.each([
    ["p1", "before all the others by its label p1"],
    ["p3", "after all the others by its label p3"],
  ])("say that the label %s gave the place", (placedBy, words) => {
    expect(lineOfParts(pointsWith(), { placedBy })).toBe(`    3 improvement, small, ${words}`);
  });

  it.each([
    [1, "1 point"],
    [1.5, "1.5 points"],
    [14 / 3, "4.67 points"],
  ])("say %d as %s", (points, words) => {
    const [line] = showBeforeNumbers({ order: [placed({ points: pointsWith({ points }) })] });
    expect(line).toBe(`1. #4  Sell books  ${words}`);
  });

  it("name what they waited for that was closed as not planned", () => {
    const lines = showBeforeNumbers({ order: [placed({ afterNotPlanned: ["#2", "acme/maps#3"] })] });
    expect(lines[2]).toBe(
      "    it waited for #2, acme/maps#3, closed as not planned: the work may lack its base",
    );
  });
});

describe("the issues that may not be taken", () => {
  it.each<[string, object, string[]]>([
    ["blocked by another issue", { kind: "blocked", by: [1, 2] }, ["    by #1, #2"]],
    [
      "blocked by an issue that boros does not take",
      { kind: "blocked_by_unlabelled", by: ["#8", "acme/maps#3"] },
      ["    by #8, acme/maps#3"],
    ],
    [
      "in a circle of issues that block each other",
      { kind: "in_circle", of: [4, 5] },
      ["    the circle: #4, #5"],
    ],
    ["waiting for a decision", { kind: "no_work_to_do", said: "needs_decision" }, []],
    ["already done", { kind: "no_work_to_do", said: "done" }, []],
    ["the same as another", { kind: "no_work_to_do", said: "same_as", sameAs: 7 }, ["    the same as #7"]],
    ["out of date", { kind: "no_work_to_do", said: "out_of_date" }, []],
    ["not read yet, or changed since it was read", { kind: "no_answer_stands" }, []],
    [
      "files in common with a stream at work",
      { kind: "files_in_common", stream: "books", files: ["src/a.ts", "src/b.ts"] },
      ["    with the stream books: src/a.ts, src/b.ts"],
    ],
  ])("are shown under their reason: %s", (heading, why, lines) => {
    expect(showBeforeNumbers({ keptOut: [issue({ why: [why] })] })).toEqual([
      `${heading}: 1`,
      "  #4  Sell books",
      ...lines,
    ]);
  });

  it("are under each of their reasons, and together with the others of the same one", () => {
    const blocked = { kind: "blocked", by: [1] };
    const inCommon = (stream: string) => ({ kind: "files_in_common", stream, files: ["src/a.ts"] });
    const keptOut = [
      issue({ why: [blocked, inCommon("books"), inCommon("maps")] }),
      issue({ number: 5, title: "Sell maps", why: [blocked] }),
    ];
    expect(show({ keptOut })[0]).toBe("0 issues may be taken, the first first; 2 may not");
    expect(showBeforeNumbers({ keptOut })).toEqual([
      "blocked by another issue: 2",
      "  #4  Sell books",
      "    by #1",
      "  #5  Sell maps",
      "    by #1",
      "files in common with a stream at work: 1",
      "  #4  Sell books",
      "    with the stream books: src/a.ts",
      "    with the stream maps: src/a.ts",
    ]);
  });
});

describe("what is told beside the order", () => {
  it.each<[string, object, string]>([
    [
      "the project does not have its issues read",
      { kind: "not_asked" },
      "there is no order: the file of the project does not have its open issues read, which the key read, in its issues, does",
    ],
    [
      "the forge could not be read",
      { kind: "not_made", why: "GitHub\nis \u001b[2Jaway." },
      "the order could not be made: GitHub is away.",
    ],
  ])("is why there is none, when %s", (_when, state, words) => {
    expect(show({ state })).toEqual([words, NOTHING_WAS_STARTED, ...NUMBERS_USED]);
  });

  it("is each trouble, before the numbers of the policy that were used", () => {
    expect(showBeforeNumbers({ troubles: ["One.", "Two."] })).toEqual(["One.", "Two."]);
    const weights = IssueOrderWeightsSchema.parse({ streamsHarmed: { ofEach: 7, most: 14 } });
    expect(show({ weights })).toContain("  each stream harmed: 7, up to 14");
  });

  it("lets no text command the terminal or add a line, and cuts a long one", () => {
    const title = `\u001b[2JSell\n  ${"w".repeat(MAX_SUMMARY_CHARS)}`;
    const files = [title];
    const why = [{ kind: "files_in_common", stream: "books", files }];
    const told = { order: [placed({ title })], keptOut: [issue({ title, why })], troubles: [title] };
    const lines = showBeforeNumbers(told);
    expect(lines).toHaveLength(6);
    expect(lines.join("")).not.toContain("\u001b");
    expect(lines[0]).toMatch(/^1\. #4 {2}Sell w+ \[cut\] {2}3 points$/);
    expect(lines[3]).toMatch(/^ {2}#4 {2}Sell w+ \[cut\]$/);
    expect(lines[4]).toMatch(/^ {4}with the stream books: Sell w+ \[cut\]$/);
    expect(lines[5]).toMatch(/^Sell w+ \[cut\]$/);
  });
});
