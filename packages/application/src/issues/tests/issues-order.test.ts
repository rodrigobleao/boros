import { InstantSchema, MS_PER_DAY, MS_PER_WEEK, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TEST_POLICY, TEST_PROJECT } from "../../testing/fakes.ts";
import {
  type IssuesUnderReading,
  issuesUnderReading,
  projectWhoseIssuesAreRead,
  START_OF_READINGS,
  tooLarge,
  workLeft,
  worthDoing,
} from "../../testing/readings-of-issues.ts";
import { historyToldBy } from "../../testing/signals.ts";
import { opened, parked } from "../../testing/stored.ts";
import { DAYS_COUNTED_FOR_ISSUES } from "../issues-counts.ts";
import { orderOpenIssues } from "../issues-order.ts";

const NOW = InstantSchema.parse(START_OF_READINGS);
const FIRST_COUNTED = START_OF_READINGS - DAYS_COUNTED_FOR_ISSUES * MS_PER_DAY;
const NO_FILES = { files: [] };
const improvement = (told: object = {}) =>
  worthDoing({
    work: "improvement",
    trouble: { kind: "no_case", costOfOneCase: "An hour." },
    ...NO_FILES,
    ...told,
  });

type Opened = Partial<{ labels: string[]; title: string; page: string; openedAt: number; by: string }>;

function openIssue(under: IssuesUnderReading, { openedAt = START_OF_READINGS, ...words }: Opened = {}) {
  return under.openIssues.open(under.project, {
    labels: ["boros"],
    ...words,
    openedAt: InstantSchema.parse(openedAt),
  });
}

async function read(answers: Readonly<Record<number, unknown>>, under = issuesUnderReading()) {
  for (const _ of Object.keys(answers)) openIssue(under);
  under.answerWith(answers);
  expect(await under.read()).toEqual({ problems: [] });
  return under;
}

const orderOf = ({ app, project }: IssuesUnderReading) => orderOpenIssues(app, project);

async function orderMade(under: IssuesUnderReading) {
  const told = await orderOf(under);
  expect(told.state).toEqual({ kind: "made" });
  return told;
}

const numbersOf = async (under: IssuesUnderReading) =>
  (await orderMade(under)).order.map(({ number }) => number);

const whyOf = async (under: IssuesUnderReading, issue: number) =>
  (await orderMade(under)).keptOut.find(({ number }) => number === issue)?.why;

const tell = ({ app }: IssuesUnderReading, ...histories: ReturnType<typeof historyToldBy>[]) =>
  app.store.transaction((tx) => tx.append(histories.flat()));

describe("the order of the open issues of a project", () => {
  it("is of the ones with the label, in letters of any case, by the points of their answers", async () => {
    const under = issuesUnderReading();
    openIssue(under, { title: "Sell books", page: "https://github.com/acme/shop/issues/1" });
    openIssue(under, { labels: ["later"] });
    openIssue(under, { labels: ["Boros"], openedAt: START_OF_READINGS - 2 * MS_PER_WEEK });
    openIssue(under);
    under.answerWith({
      1: improvement(),
      2: improvement(),
      3: tooLarge({ left: workLeft({ work: "clean_up", size: "large", ...NO_FILES }) }),
      4: { kind: "same_as", issue: 1 },
    });
    await under.read();
    expect(await orderOf(under)).toEqual({
      state: { kind: "made" },
      weights: TEST_POLICY.issueOrder,
      order: [
        {
          place: 1,
          number: 1,
          title: "Sell books",
          page: "https://github.com/acme/shop/issues/1",
          afterNotPlanned: [],
          points: {
            points: 3,
            ofWork: 3,
            ofStreamsHarmed: 0,
            ofIssuesLetGoOn: 0,
            ofWeeksOpen: 0,
            dividedBy: 1,
            counted: {
              kind: "improvement",
              size: "small",
              streamsHarmed: 0,
              issuesLetGoOn: 0,
              weeksOpen: 0,
            },
          },
        },
        {
          place: 2,
          number: 3,
          title: "Issue 3",
          afterNotPlanned: [],
          points: {
            points: 1.5,
            ofWork: 1,
            ofStreamsHarmed: 0,
            ofIssuesLetGoOn: 0,
            ofWeeksOpen: 2,
            dividedBy: 2,
            counted: { kind: "clean_up", size: "large", streamsHarmed: 0, issuesLetGoOn: 0, weeksOpen: 2 },
          },
        },
      ],
      keptOut: [
        {
          number: 4,
          title: "Issue 4",
          afterNotPlanned: [],
          points: undefined,
          why: [{ kind: "no_work_to_do", said: "same_as", sameAs: 1 }],
        },
      ],
      troubles: [],
    });
  });

  it("follows the weights of the policy and the labels of the owner", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, issueOrder: { work: { cleanUp: 9 } } });
    const under = issuesUnderReading({ policy });
    openIssue(under);
    openIssue(under);
    openIssue(under, { labels: ["boros", "p1"] });
    under.answerWith({ 1: improvement(), 2: improvement({ work: "clean_up" }), 3: improvement() });
    await under.read();
    expect(await numbersOf(under)).toEqual([3, 2, 1]);
    const { order, weights } = await orderOf(under);
    expect(order.map(({ place, placedBy }) => [place, placedBy])).toEqual([
      [1, "p1"],
      [2, undefined],
      [3, undefined],
    ]);
    expect(weights).toEqual(policy.issueOrder);
  });

  it("keeps out an issue whose answer is gone out of date, or that nobody read", async () => {
    const under = await read({ 1: improvement(), 2: improvement() });
    under.openIssues.change(under.project, 1, { text: "Another" });
    openIssue(under);
    expect(await numbersOf(under)).toEqual([2]);
    expect(await whyOf(under, 1)).toEqual([{ kind: "no_answer_stands" }]);
    expect(await whyOf(under, 3)).toEqual([{ kind: "no_answer_stands" }]);
  });

  it("asks no agent and records nothing, and is the same when asked again", async () => {
    const under = await read({ 1: improvement(), 2: improvement() });
    const looks = await under.looks();
    const first = await orderOf(under);
    expect(await orderOf(under)).toEqual(first);
    expect(under.asked()).toHaveLength(1);
    expect(await under.looks()).toEqual(looks);
    expect(await under.app.store.transaction((tx) => tx.streams())).toEqual([]);
  });

  it("is empty for a project whose file does not ask for the reading, and the forge is asked nothing", async () => {
    const under = await read({ 1: improvement() });
    const listed = under.openIssues.timesListed;
    const { issueOrder: weights } = TEST_POLICY;
    const nothing = { state: { kind: "not_asked" }, order: [], keptOut: [], troubles: [], weights };
    expect(await orderOpenIssues(under.app, projectWhoseIssuesAreRead(null))).toEqual(nothing);
    expect(await orderOpenIssues(under.app, TEST_PROJECT)).toEqual(nothing);
    expect(under.openIssues.timesListed).toBe(listed);
  });

  it("says that the newest issues are missing when the list was cut short", async () => {
    const under = await read({ 1: improvement(), 2: improvement() });
    under.openIssues.mostListed = 1;
    expect((await orderOf(under)).troubles).toEqual([
      "The project has more open issues than boros lists, and the newest ones are not in the order.",
    ]);
  });
});

describe("the streams that the trouble of an issue harmed", () => {
  const harmed = (streams: readonly (readonly [string, number])[]) =>
    worthDoing({
      trouble: { kind: "seen", streams: streams.map(([stream, event]) => ({ stream, event })), where: "So." },
      ...NO_FILES,
    });

  it("count when the log holds the event in the last thirty days, each once", async () => {
    const under = issuesUnderReading();
    const cancelled = parked("So.", "cancelled");
    await tell(
      under,
      historyToldBy("books", [
        [FIRST_COUNTED, opened],
        [NOW, cancelled],
      ]),
      historyToldBy("maps", [
        [FIRST_COUNTED - 1, opened],
        [FIRST_COUNTED, cancelled],
      ]),
    );
    await read(
      {
        1: harmed([
          ["books", 1],
          ["books", 2],
          ["maps", 2],
        ]),
        2: harmed([
          ["maps", 1],
          ["books", 3],
          ["pens", 1],
        ]),
        3: worthDoing({ trouble: { kind: "no_case", costOfOneCase: "An hour." }, ...NO_FILES }),
      },
      under,
    );
    const { order } = await orderOf(under);
    expect(order.map(({ number, points }) => [number, points.ofWork, points.ofStreamsHarmed])).toEqual([
      [1, 8, 2],
      [2, 4, 0],
      [3, 4, 0],
    ]);
  });
});

describe("the blocks of the issues", () => {
  it("are asked of the issues that have any, and keep an issue out until each one is closed", async () => {
    const under = await read({ 1: improvement(), 2: improvement(), 3: improvement() });
    const { openIssues, project } = under;
    openIssues.block(project, 1, 2);
    openIssues.block(project, 1, 3);
    expect(await numbersOf(under)).toEqual([2, 3]);
    expect(openIssues.blocksAskedOf).toEqual([1]);
    expect(await whyOf(under, 1)).toEqual([{ kind: "blocked", by: [2, 3] }]);

    openIssues.close(project, 2);
    expect(await whyOf(under, 1)).toEqual([{ kind: "blocked", by: [3] }]);
    openIssues.close(project, 3, "closed_as_not_planned");
    const { order, keptOut, troubles } = await orderOf(under);
    expect(order).toMatchObject([{ number: 1, afterNotPlanned: ["#3"] }]);
    expect([keptOut, troubles]).toEqual([[], []]);
  });

  it("are also what an answer says has to come first, once that issue is closed no more", async () => {
    const under = await read({ 1: improvement({ comesAfter: [2] }), 2: improvement() });
    expect(await whyOf(under, 1)).toEqual([{ kind: "blocked", by: [2] }]);
    under.openIssues.close(under.project, 2);
    expect(await numbersOf(under)).toEqual([1]);
  });

  it("are told when the issue that blocks does not carry the label, or is in another repository", async () => {
    const under = issuesUnderReading();
    for (const labels of [["boros"], ["later"], ["boros"]]) openIssue(under, { labels });
    under.answerWith({ 1: improvement(), 2: improvement(), 3: improvement({ comesAfter: [2] }) });
    await under.read();
    const { openIssues, project } = under;
    openIssues.block(project, 1, 2);
    openIssues.block(project, 1, { number: 3, elsewhere: "acme/maps", status: "open" });
    const { order, keptOut, troubles } = await orderOf(under);
    expect(order).toEqual([]);
    expect(keptOut).toMatchObject([
      { number: 1, why: [{ kind: "blocked_by_unlabelled", by: ["#2", "acme/maps#3"] }] },
      { number: 3, why: [{ kind: "blocked_by_unlabelled", by: ["#2"] }] },
    ]);
    const why =
      "which boros does not take: no issue of its people there carries the label boros, so nobody would ever lift the block.";
    expect(troubles).toEqual([
      `The issue #1 is blocked by #2, acme/maps#3, ${why}`,
      `The issue #3 is blocked by #2, ${why}`,
    ]);
  });

  it("are told as a trouble, with their numbers, when they go in a circle at the forge", async () => {
    const under = await read({ 1: improvement(), 2: improvement(), 3: improvement() });
    under.openIssues.block(under.project, 1, 2);
    under.openIssues.block(under.project, 2, 1);
    const { order, troubles } = await orderOf(under);
    expect(order.map(({ number }) => number)).toEqual([3]);
    expect(troubles).toEqual([
      "The issues #1, #2 block each other at the forge in a circle, and none of them can be taken until one of these blocks is removed.",
    ]);
  });
});
