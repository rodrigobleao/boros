import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { IssueOrderWeightsSchema } from "../../policy/issue-order-weights.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import { InstantSchema } from "../../shared/instant.ts";
import { MS_PER_WEEK } from "../../shared/units.ts";
import { type AnswerToOrderBy, type FactsOfOrder, orderIssuesByPoints } from "../issue-order.ts";
import { KINDS_OF_ISSUE_WORK, SIZES_OF_ISSUE_WORK } from "../work-of-issue.ts";

const WEEKS = 10;
const NOW = InstantSchema.parse(WEEKS * MS_PER_WEEK);
const MOST_ISSUES = 8;
const FILES = ["src/a.ts", "src/b.ts", "docs/all.md"];

const files = fc.subarray(FILES);
const points = fc.integer({ min: 0, max: 20 });
const upToMost = fc.record({ ofEach: points, most: points });
const divisor = fc.constantFrom(1, 1.5, 2, 7);

const weights = fc
  .record({
    work: fc.record({
      securityFlaw: points,
      defectNeverSeen: points,
      moreWhenSeen: points,
      improvement: points,
      cleanUp: points,
    }),
    streamsHarmed: upToMost,
    issuesLetGoOn: upToMost,
    weeksOpen: upToMost,
    dividedBy: fc.record({ small: divisor, medium: divisor, large: divisor }),
  })
  .map(({ work: { moreWhenSeen, ...work }, ...rest }) =>
    IssueOrderWeightsSchema.parse({
      ...rest,
      work: { ...work, defectSeen: work.defectNeverSeen + moreWhenSeen },
    }),
  );

const answer: fc.Arbitrary<AnswerToOrderBy> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant("work_to_do" as const),
      work: fc.record({
        kind: fc.constantFrom(...KINDS_OF_ISSUE_WORK),
        size: fc.constantFrom(...SIZES_OF_ISSUE_WORK),
        streamsHarmed: fc.nat({ max: 7 }),
        files,
      }),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.constantFrom<AnswerToOrderBy>({ kind: "none" }, { kind: "no_work_to_do", said: "done" }),
  },
);

const blocks = fc.array(fc.integer({ min: 1, max: MOST_ISSUES + 1 }), { maxLength: 2 });

const issue = fc.record({
  number: fc.integer({ min: 1, max: MOST_ISSUES }),
  labels: fc.subarray(["boros", "p1", "p3"]),
  openedAt: fc.integer({ min: 0, max: NOW }).map((instant) => InstantSchema.parse(instant)),
  answer,
  blockedAtForge: fc.oneof(fc.constant([]), blocks),
  blockedByAnswer: fc.oneof(fc.constant([]), blocks),
  blockedElsewhere: fc.oneof(
    { weight: 5, arbitrary: fc.constant([]) },
    { weight: 1, arbitrary: fc.constant(["acme/a#1"]) },
  ),
});

const facts: fc.Arbitrary<FactsOfOrder> = fc.record({
  issues: fc.uniqueArray(issue, { selector: ({ number }) => number, minLength: 1, maxLength: MOST_ISSUES }),
  streams: fc.uniqueArray(
    fc.record({
      stream: fc.constantFrom("books", "maps").map((id) => StreamIdSchema.parse(id)),
      changed: files,
      saidToTouch: files,
    }),
    { selector: ({ stream }) => stream, maxLength: 2 },
  ),
  lastChanges: fc.array(files, { maxLength: 4 }),
  weights,
  now: fc.constant(NOW),
});

const numbersInOrder = (asked: FactsOfOrder) => orderIssuesByPoints(asked).order.map(({ number }) => number);

const shuffled = <Value>(values: readonly Value[]) =>
  fc.shuffledSubarray([...values], { minLength: values.length, maxLength: values.length });

const factsInTwoOrders = facts.chain((asked) =>
  fc
    .tuple(
      shuffled(asked.issues).chain((issues) =>
        fc.tuple(
          ...issues.map((each) =>
            fc
              .tuple(shuffled(each.blockedAtForge), shuffled(each.blockedByAnswer), shuffled(each.labels))
              .map(([blockedAtForge, blockedByAnswer, labels]) => ({
                ...each,
                blockedAtForge,
                blockedByAnswer,
                labels,
              })),
          ),
        ),
      ),
      shuffled(asked.streams),
      shuffled(asked.lastChanges),
    )
    .map(([issues, streams, lastChanges]) => ({ asked, other: { ...asked, issues, streams, lastChanges } })),
);

describe("the order of the issues, whatever the facts and the weights", () => {
  it("holds each issue once, in the order or apart with a reason", async () => {
    await fc.assert(
      fc.property(facts, (asked) => {
        const { order, keptOut } = orderIssuesByPoints(asked);
        const told = [...order, ...keptOut].map(({ number }) => number);
        expect(told.sort()).toEqual(asked.issues.map(({ number }) => number).sort());
        expect(keptOut.filter(({ why }) => why.length === 0)).toEqual([]);
      }),
    );
  });

  it("is the same whatever the order of the input", async () => {
    await fc.assert(
      fc.property(factsInTwoOrders, ({ asked, other }) => {
        expect(orderIssuesByPoints(other)).toEqual(orderIssuesByPoints(asked));
      }),
    );
  });

  it("more harm never puts an issue later", async () => {
    let timesMoved = 0;
    const more = fc.record({ asked: facts, chosen: fc.nat(), moreHarm: fc.integer({ min: 1, max: 4 }) });
    await fc.assert(
      fc.property(more, ({ asked, chosen, moreHarm }) => {
        const before = numbersInOrder(asked);
        const number = before[chosen % Math.max(1, before.length)];
        fc.pre(number !== undefined);
        const issues = asked.issues.map((each) => {
          if (each.number !== number || each.answer.kind !== "work_to_do") return each;
          const { work } = each.answer;
          const streamsHarmed = work.streamsHarmed + moreHarm;
          return { ...each, answer: { kind: "work_to_do" as const, work: { ...work, streamsHarmed } } };
        });
        const after = numbersInOrder({ ...asked, issues });
        expect(after.indexOf(number)).toBeGreaterThanOrEqual(0);
        expect(after.indexOf(number)).toBeLessThanOrEqual(before.indexOf(number));
        if (after.indexOf(number) < before.indexOf(number)) timesMoved += 1;
      }),
      { numRuns: 500 },
    );
    expect(timesMoved).toBeGreaterThan(0);
  });

  it("never has a blocked issue before what blocks it: it is apart until the block is lifted", async () => {
    await fc.assert(
      fc.property(facts, (asked) => {
        const inOrder = numbersInOrder(asked);
        const blocked = asked.issues.filter(
          ({ blockedAtForge, blockedElsewhere }) => blockedAtForge.length + blockedElsewhere.length > 0,
        );
        expect(blocked.filter(({ number }) => inOrder.includes(number))).toEqual([]);
      }),
      { numRuns: 500 },
    );
  });

  it("gives an issue at least the points of each one that it blocks", async () => {
    let pairs = 0;
    await fc.assert(
      fc.property(facts, (asked) => {
        const { order, keptOut } = orderIssuesByPoints(asked);
        const pointsOf = new Map([...order, ...keptOut].map(({ number, points: told }) => [number, told]));
        const compared = asked.issues.flatMap(({ number, blockedAtForge }) =>
          blockedAtForge.flatMap((blocker) => {
            const [ofBlocker, ofBlocked] = [pointsOf.get(blocker), pointsOf.get(number)];
            return ofBlocker && ofBlocked ? [ofBlocker.points - ofBlocked.points] : [];
          }),
        );
        pairs += compared.length;
        expect(compared.filter((more) => more < 0)).toEqual([]);
      }),
      { numRuns: 500 },
    );
    expect(pairs).toBeGreaterThan(0);
  });

  it("follows an answer that says what comes first, unless the two are on one circle", async () => {
    const chain = fc.record({ asked: facts, first: fc.integer({ min: 1, max: MOST_ISSUES }) });
    await fc.assert(
      fc.property(chain, ({ asked, first }) => {
        const issues = asked.issues.map((each) => ({
          ...each,
          blockedAtForge: [],
          blockedElsewhere: [],
          blockedByAnswer: each.number > first ? [first] : [],
        }));
        const order = numbersInOrder({ ...asked, issues });
        expect(order.filter((number) => number > first)).toEqual([]);
      }),
    );
  });
});
