import { describe, expect, it } from "vitest";
import { IssueOrderWeightsSchema } from "../../policy/issue-order-weights.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import { InstantSchema } from "../../shared/instant.ts";
import { MS_PER_WEEK } from "../../shared/units.ts";
import {
  ANSWERS_WITH_NO_WORK_TO_DO,
  type FactsOfOrder,
  type IssueToOrder,
  orderIssuesByPoints,
  type WorkOfIssue,
} from "../issue-order.ts";

const NOW = InstantSchema.parse(10 * MS_PER_WEEK);
const openedWeeksAgo = (weeks: number) => InstantSchema.parse(NOW - weeks * MS_PER_WEEK);

type Told = Partial<Omit<IssueToOrder, "number" | "answer">> & Partial<WorkOfIssue>;

function issue(number: number, told: Told = {}): IssueToOrder {
  const { kind = "improvement", size = "small", streamsHarmed = 0, files = [], ...rest } = told;
  return {
    number,
    labels: [],
    openedAt: NOW,
    blockedAtForge: [],
    blockedByAnswer: [],
    blockedElsewhere: [],
    answer: { kind: "work_to_do", work: { kind, size, streamsHarmed, files } },
    ...rest,
  };
}

const orderOf = (issues: readonly IssueToOrder[], rest: Partial<FactsOfOrder> = {}) =>
  orderIssuesByPoints({
    issues,
    streams: [],
    lastChanges: [],
    weights: IssueOrderWeightsSchema.parse({}),
    now: NOW,
    ...rest,
  });

const numbersInOrder = (...asked: Parameters<typeof orderOf>) =>
  orderOf(...asked).order.map(({ number }) => number);

const pointsOf = (...asked: Parameters<typeof orderOf>) => orderOf(...asked).order[0]?.points;

const whyKeptOut = (number: number, ...asked: Parameters<typeof orderOf>) =>
  orderOf(...asked).keptOut.find((each) => each.number === number)?.why;

const stream = (id: string, files: { changed?: string[]; saidToTouch?: string[] }) => ({
  stream: StreamIdSchema.parse(id),
  changed: [],
  saidToTouch: [],
  ...files,
});

describe("the points of an issue", () => {
  it("are 15 for a small defect seen in three streams that lets two issues go on", () => {
    const issues = [
      issue(1, { kind: "defect", streamsHarmed: 3 }),
      issue(2, { blockedAtForge: [1] }),
      issue(3, { blockedAtForge: [1] }),
    ];
    expect(pointsOf(issues)).toEqual({
      points: 15,
      ofWork: 8,
      ofStreamsHarmed: 3,
      ofIssuesLetGoOn: 4,
      ofWeeksOpen: 0,
      dividedBy: 1,
      counted: { kind: "defect", size: "small", streamsHarmed: 3, issuesLetGoOn: 2, weeksOpen: 0 },
    });
  });

  it("are 4.7 for a medium improvement that lets one issue go on after two weeks", () => {
    const issues = [
      issue(1, { size: "medium", openedAt: openedWeeksAgo(2) }),
      issue(2, { kind: "clean_up", blockedAtForge: [1] }),
    ];
    const points = pointsOf(issues);
    expect(points).toMatchObject({ ofWork: 3, ofIssuesLetGoOn: 2, ofWeeksOpen: 2, dividedBy: 1.5 });
    expect(points?.counted).toMatchObject({ size: "medium", issuesLetGoOn: 1, weeksOpen: 2 });
    expect(points?.points.toFixed(1)).toBe("4.7");
  });

  it.each<[string, Told, number]>([
    ["a flaw of security", { kind: "security_flaw" }, 8],
    ["a defect that harmed one stream", { kind: "defect", streamsHarmed: 1 }, 9],
    ["a defect that was never seen", { kind: "defect" }, 4],
    ["an improvement", {}, 3],
    ["a clean-up", { kind: "clean_up" }, 1],
    ["an improvement whose trouble harmed five streams", { streamsHarmed: 5 }, 8],
    ["an improvement whose trouble harmed six streams", { streamsHarmed: 6 }, 8],
    ["large work", { kind: "defect", size: "large" }, 2],
    ["an issue a moment before its first week", { openedAt: InstantSchema.parse(NOW - MS_PER_WEEK + 1) }, 3],
    ["an issue of a week", { openedAt: openedWeeksAgo(1) }, 4],
    ["an issue of three weeks", { openedAt: openedWeeksAgo(3) }, 6],
    ["an issue of four weeks", { openedAt: openedWeeksAgo(4) }, 6],
    ["an issue opened after now, by another clock", { openedAt: openedWeeksAgo(-2) }, 3],
  ])("of %s", (_what, told, points) => {
    expect(pointsOf([issue(1, told)])?.points).toBe(points);
  });

  it("count each issue that waits for it, also through others, up to three of them", () => {
    const chain = (waiting: number) =>
      Array.from({ length: waiting + 1 }, (_, index) =>
        issue(index + 1, { kind: "clean_up", blockedAtForge: index === 0 ? [] : [index] }),
      );
    const letGoOn = [0, 1, 2, 3, 4].map((waiting) => pointsOf(chain(waiting))?.ofIssuesLetGoOn);
    expect(letGoOn).toEqual([0, 2, 4, 6, 6]);
  });

  it("are the ones of the best issue that it blocks, also through one with no points, and it is named", () => {
    const issues = [
      issue(1, { kind: "clean_up", size: "large" }),
      { ...issue(2, { blockedAtForge: [1] }), answer: { kind: "none" } as const },
      issue(3, { kind: "defect", blockedAtForge: [2] }),
      issue(4, { kind: "security_flaw", streamsHarmed: 2, blockedAtForge: [2] }),
      issue(5, { kind: "security_flaw", streamsHarmed: 2, blockedAtForge: [2] }),
    ];
    expect(pointsOf(issues)).toEqual({
      points: 10,
      ofWork: 1,
      ofStreamsHarmed: 0,
      ofIssuesLetGoOn: 6,
      ofWeeksOpen: 0,
      dividedBy: 2,
      counted: { kind: "clean_up", size: "large", streamsHarmed: 0, issuesLetGoOn: 4, weeksOpen: 0 },
      inheritedFrom: 4,
    });
  });

  it("name the lowest number among equally good issues that it blocks, whichever is reached first", () => {
    const issues = [
      issue(1, { kind: "clean_up" }),
      issue(2, { kind: "clean_up", blockedAtForge: [1] }),
      issue(4, { kind: "security_flaw", blockedAtForge: [2] }),
      issue(5, { kind: "security_flaw", blockedAtForge: [1] }),
    ];
    expect(pointsOf(issues)).toMatchObject({ points: 8, inheritedFrom: 4 });
  });

  it("do not count an issue of a circle as one that it lets go on itself", () => {
    const { keptOut } = orderOf([issue(1, { blockedAtForge: [2] }), issue(2, { blockedAtForge: [1] })]);
    expect(keptOut.map(({ points }) => points?.counted.issuesLetGoOn)).toEqual([1, 1]);
  });

  it("stay its own when no issue that it blocks has more", () => {
    const equal = [
      issue(1),
      issue(2, { kind: "defect", streamsHarmed: 0, blockedAtForge: [1], size: "small" }),
    ];
    expect(pointsOf(equal)).toMatchObject({ points: 5 });
    const same = [issue(1), issue(2, { streamsHarmed: 2, blockedAtForge: [1] })];
    expect(pointsOf(same)).toMatchObject({ points: 5 });
    expect(pointsOf(same)).not.toHaveProperty("inheritedFrom");
  });

  it("are told of an issue that is kept out as well, when its answer says what to do", () => {
    const { keptOut } = orderOf([issue(1), issue(2, { blockedAtForge: [1] })]);
    expect(keptOut).toMatchObject([{ number: 2, points: { points: 3 } }]);
  });
});

describe("the order of the issues", () => {
  it("is by points, the lower number first in a tie, and p1 before all and p3 after all", () => {
    const issues = [
      issue(1, { kind: "security_flaw", labels: ["boros", "P3"] }),
      issue(2, { kind: "clean_up" }),
      issue(3),
      issue(4),
      issue(5, { kind: "defect" }),
      issue(6, { kind: "clean_up", labels: [" p1 "] }),
      issue(7, { labels: ["p1", "p3"] }),
      issue(8, { labels: ["p2", "p10"] }),
    ];
    expect(numbersInOrder(issues)).toEqual([7, 6, 5, 3, 4, 8, 2, 1]);
    const placed = orderOf(issues).order.map(({ placedBy }) => placedBy);
    const none = undefined;
    expect(placed).toEqual(["p1", "p1", none, none, none, none, none, "p3"]);
  });

  it("leaves a clean-up that blocks nothing of worth at the end by its points alone", () => {
    const cleanUps = [issue(1, { kind: "clean_up" }), issue(2, { kind: "clean_up" })];
    const waiting = issue(5, { kind: "defect", blockedAtForge: [2] });
    expect(numbersInOrder([...cleanUps, issue(3), issue(4, { kind: "defect" }), waiting])).toEqual([
      2, 4, 3, 1,
    ]);
  });
});

describe("an issue that may not be taken", () => {
  it("is told apart when no answer stands, or when the answer leaves nothing to carry out", () => {
    const issues: IssueToOrder[] = [
      { ...issue(1), answer: { kind: "none" } },
      { ...issue(2), answer: { kind: "no_work_to_do", said: "done" } },
      { ...issue(3), answer: { kind: "no_work_to_do", said: "same_as", sameAs: 2 } },
    ];
    expect(ANSWERS_WITH_NO_WORK_TO_DO).toEqual(["needs_decision", "done", "same_as", "out_of_date"]);
    expect(orderOf(issues)).toEqual({
      order: [],
      circles: [],
      keptOut: [
        { number: 1, points: undefined, why: [{ kind: "no_answer_stands" }] },
        { number: 2, points: undefined, why: [{ kind: "no_work_to_do", said: "done" }] },
        { number: 3, points: undefined, why: [{ kind: "no_work_to_do", said: "same_as", sameAs: 2 }] },
      ],
    });
  });

  it("names what blocks it, at the forge or by its answer, and apart what does not carry the label", () => {
    const issues = [
      issue(1),
      issue(2),
      issue(3, {
        blockedAtForge: [2, 9],
        blockedByAnswer: [1, 8],
        blockedElsewhere: ["acme/b#4", "acme/a#4"],
      }),
      issue(4, { blockedElsewhere: ["acme/a#4"] }),
    ];
    expect(whyKeptOut(3, issues)).toEqual([
      { kind: "blocked", by: [1, 2] },
      { kind: "blocked_by_unlabelled", by: ["#8", "#9", "acme/a#4", "acme/b#4"] },
    ]);
    expect(whyKeptOut(4, issues)).toEqual([{ kind: "blocked_by_unlabelled", by: ["acme/a#4"] }]);
  });

  it("is each one of a circle at the forge, and not what only waits for the circle", () => {
    const issues = [
      issue(1, { blockedAtForge: [3] }),
      issue(2, { blockedAtForge: [1] }),
      issue(3, { blockedAtForge: [2] }),
      issue(4, { blockedAtForge: [3] }),
      issue(5, { blockedAtForge: [6] }),
      issue(6, { blockedAtForge: [5] }),
      issue(7),
    ];
    expect(orderOf(issues).circles).toEqual([
      [1, 2, 3],
      [5, 6],
    ]);
    expect(numbersInOrder(issues)).toEqual([7]);
    expect(whyKeptOut(1, issues)).toEqual([
      { kind: "blocked", by: [3] },
      { kind: "in_circle", of: [1, 2, 3] },
    ]);
    expect(whyKeptOut(4, issues)).toEqual([{ kind: "blocked", by: [3] }]);
  });

  it("is in no circle for being what a circle waits for", () => {
    const issues = [
      issue(1, { blockedAtForge: [2, 3] }),
      issue(2, { blockedAtForge: [1] }),
      issue(3, { kind: "defect" }),
    ];
    expect(orderOf(issues)).toMatchObject({ order: [{ number: 3 }], circles: [[1, 2]] });
  });

  it("is not one whose answer alone closes a circle: that answer counts for nothing", () => {
    const eachAfterOther = [issue(1, { blockedByAnswer: [2] }), issue(2, { blockedByAnswer: [1] })];
    expect(orderOf(eachAfterOther)).toMatchObject({ order: [{ number: 1 }, { number: 2 }], circles: [] });
    const itself = [issue(1, { blockedByAnswer: [1] })];
    expect(numbersInOrder(itself)).toEqual([1]);
    const againstForge = [
      issue(1, { blockedByAnswer: [3] }),
      issue(2, { blockedAtForge: [1] }),
      issue(3, { blockedAtForge: [2] }),
    ];
    expect(numbersInOrder(againstForge)).toEqual([1]);
    expect(whyKeptOut(2, againstForge)).toEqual([{ kind: "blocked", by: [1] }]);
  });
});

describe("the files that an issue has in common with a stream at work", () => {
  const issues = [issue(1, { files: ["src/maps.ts", "docs/all.md", "src/books.ts"] }), issue(2)];
  const books = stream("books", { changed: ["src/books.ts", "docs/all.md"] });

  it("keep it out, and are told with each stream, also when a pattern of the stream only says so", () => {
    const maps = stream("atlas", { saidToTouch: ["src/ma*.ts"] });
    const others = stream("pens", { changed: ["src/pens.ts"], saidToTouch: ["tests/**"] });
    const keptOut = whyKeptOut(1, issues, { streams: [others, books, maps] });
    expect(keptOut).toEqual([
      { kind: "files_in_common", stream: "atlas", files: ["src/maps.ts"] },
      { kind: "files_in_common", stream: "books", files: ["docs/all.md", "src/books.ts"] },
    ]);
    expect(numbersInOrder(issues, { streams: [books] })).toEqual([2]);
  });

  it("count for nothing when more than a third of the last changes touched them, and not at a third", () => {
    const streams = [stream("books", { changed: ["docs/all.md"] })];
    const aThird = [["docs/all.md", "docs/all.md"], ["src/a.ts"], ["src/b.ts"]];
    expect(numbersInOrder(issues, { streams, lastChanges: aThird })).toEqual([2]);
    const moreThanAThird = [...aThird, ["docs/all.md"]];
    expect(numbersInOrder(issues, { streams, lastChanges: moreThanAThird })).toEqual([1, 2]);
  });
});
