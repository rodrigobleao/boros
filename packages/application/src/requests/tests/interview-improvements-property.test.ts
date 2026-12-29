import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  fittedInterviewAnswerFrom,
  type GivenInterviewAnswer,
  givenInterviewAnswer,
  givenInterviewImprovement,
  givenInterviewPoint,
  givenInterviewUnit,
} from "../../testing/interviews.ts";
import { checkInterviewAnswer } from "../interview-checks.ts";
import { buildIntentOfUnit, type FittedInterviewAnswer } from "../interview-fitting.ts";
import { type InterviewAnswerOnceTaken, takeImprovements } from "../interview-improvements-taken.ts";

const MARK_OF_AN_IMPROVEMENT = "§";
const UNIT_NAMES = ["read-orders", "write-file", "send-file", "count-orders"];
const RUNS_THAT_MEET_EVERY_PLACE = { numRuns: 500 };

const EVERY_PLACE = [
  "after the statements of a unit",
  "where one statement stood",
  "where several of one unit stood",
  "in the first of several units",
];

type ImprovementOfWork = { readonly statements: number; readonly goesTo: number };

type WorkWithImprovements = {
  readonly holderOfStatement: readonly number[];
  readonly holderOfPoint: readonly number[];
  readonly replacedBy: readonly (number | undefined)[];
  readonly improvements: readonly ImprovementOfWork[];
  readonly unitCount: number;
};

const works: fc.Arbitrary<WorkWithImprovements> = fc
  .record({
    unitCount: fc.integer({ min: 1, max: UNIT_NAMES.length }),
    statementCount: fc.integer({ min: 1, max: 10 }),
    improvementCount: fc.integer({ min: 1, max: 5 }),
  })
  .chain(({ unitCount, statementCount, improvementCount }) => {
    const unit = fc.nat({ max: unitCount - 1 });
    const ofEachStatement = { minLength: statementCount, maxLength: statementCount };
    return fc.record({
      holderOfStatement: fc.array(unit, ofEachStatement),
      holderOfPoint: fc.array(unit, { maxLength: 4 }),
      replacedBy: fc.array(
        fc.option(fc.nat({ max: improvementCount - 1 }), { nil: undefined }),
        ofEachStatement,
      ),
      improvements: fc.array(fc.record({ statements: fc.integer({ min: 1, max: 3 }), goesTo: unit }), {
        minLength: improvementCount,
        maxLength: improvementCount,
      }),
      unitCount: fc.constant(unitCount),
    });
  });

const worksWithTwoOrders = works.chain((work) => {
  const everyId = work.improvements.map((_, index) => `i${index + 1}`);
  return fc.shuffledSubarray(everyId).chain((ids) =>
    fc.record({
      work: fc.constant(work),
      ids: fc.constant(ids),
      sameIds: fc.shuffledSubarray(ids, { minLength: ids.length, maxLength: ids.length }),
    }),
  );
});

function placesOf<Value>(values: readonly Value[], wanted: Value): number[] {
  return values.flatMap((value, index) => (value === wanted ? [index] : []));
}

function newStatementsOf(improvement: number, { improvements }: WorkWithImprovements): string[] {
  const count = improvements[improvement]?.statements ?? 0;
  return Array.from({ length: count }, (_, index) => `${MARK_OF_AN_IMPROVEMENT}${improvement} new ${index}`);
}

function answerOfWork(work: WorkWithImprovements): GivenInterviewAnswer {
  const text = `${MARK_OF_AN_IMPROVEMENT} said`;
  return givenInterviewAnswer({
    behaviour: work.holderOfStatement.map((_, index) => `asked ${index}`),
    decided: work.holderOfPoint.map((_, index) =>
      givenInterviewPoint({ taken: `taken ${index}`, source: { kind: "judgment" } }),
    ),
    units: UNIT_NAMES.slice(0, work.unitCount).map((name, unit) =>
      givenInterviewUnit({
        name,
        why: `why ${unit}`,
        holds: [
          ...placesOf(work.holderOfPoint, unit).map((place) => `d${place + 1}`),
          ...placesOf(work.holderOfStatement, unit).map((place) => `b${place + 1}`),
        ],
      }),
    ),
    improvements: work.improvements.map(({ goesTo }, index) =>
      givenInterviewImprovement({
        ...{ asked: text, better: text, reason: text, cost: text },
        replaces: placesOf(work.replacedBy, index).map((place) => `b${place + 1}`),
        statements: newStatementsOf(index, work),
        unit: UNIT_NAMES[goesTo],
      }),
    ),
  });
}

function placeOfImprovement(improvement: number, work: WorkWithImprovements) {
  const replaced = placesOf(work.replacedBy, improvement);
  const holders = replaced.map((place) => work.holderOfStatement[place] ?? 0);
  if (replaced.length === 0) {
    return { kind: EVERY_PLACE[0], unit: work.improvements[improvement]?.goesTo, statement: undefined };
  }
  const unit = Math.min(...holders);
  const statement = replaced[holders.indexOf(unit)];
  if (replaced.length === 1) return { kind: EVERY_PLACE[1], unit, statement };
  return { kind: new Set(holders).size === 1 ? EVERY_PLACE[2] : EVERY_PLACE[3], unit, statement };
}

function intentsExpectedOf(work: WorkWithImprovements, taken: readonly number[]): string[] {
  const inOrder = [...taken].sort((one, other) => one - other);
  const places = inOrder.map((improvement) => ({
    ...placeOfImprovement(improvement, work),
    lines: newStatementsOf(improvement, work),
  }));
  return Array.from({ length: work.unitCount }, (_, unit) => {
    const here = places.filter((place) => place.unit === unit);
    const lines = work.holderOfStatement.flatMap((holder, index) => {
      if (inOrder.includes(work.replacedBy[index] ?? -1)) {
        return here.filter(({ statement }) => statement === index).flatMap((place) => place.lines);
      }
      return holder === unit ? [`asked ${index}`] : [];
    });
    const added = here.filter(({ statement }) => statement === undefined).flatMap((place) => place.lines);
    const points = placesOf(work.holderOfPoint, unit).map((index) => `taken ${index}`);
    return [`why ${unit}`, ...lines, ...added, ...points].join("\n");
  });
}

function checkedAnswerOf(work: WorkWithImprovements): FittedInterviewAnswer {
  const answer = fittedInterviewAnswerFrom(answerOfWork(work));
  const checked = checkInterviewAnswer({ answer, streams: [], files: new Map() });
  if (checked.kind === "refused") throw new Error(checked.why);
  return checked.answer;
}

function answerOnceTaken(work: WorkWithImprovements, ids: readonly string[]): InterviewAnswerOnceTaken {
  const taken = takeImprovements(checkedAnswerOf(work), ids);
  if (taken.kind === "refused") throw new Error(taken.why);
  return taken.answer;
}

function intentsOf(answer: InterviewAnswerOnceTaken): string[] {
  return answer.units.map((unit) => buildIntentOfUnit(unit, answer));
}

describe("the improvements of any answer", () => {
  it("change no intent while none is taken, and no intent holds a word of one", async () => {
    await fc.assert(
      fc.property(works, (work) => {
        const asked = intentsOf(checkedAnswerOf(work));
        expect(asked).toEqual(intentsExpectedOf(work, []));
        expect(intentsOf(answerOnceTaken(work, []))).toEqual(asked);
        expect(asked.join()).not.toContain(MARK_OF_AN_IMPROVEMENT);
      }),
    );
  });

  it("leave every statement and no other id held by exactly one unit, whichever one is taken", async () => {
    await fc.assert(
      fc.property(works, (work) => {
        for (const index of work.improvements.keys()) {
          const { behaviour, decided, units } = answerOnceTaken(work, [`i${index + 1}`]);
          const statements = behaviour.map(({ id }) => id).sort();
          const points = new Set(decided.map(({ id }) => id));
          const held = units.flatMap(({ holds }) => holds).filter((id) => !points.has(id));
          expect(held.sort()).toEqual(statements);
          expect(new Set(statements).size).toBe(statements.length);
          const gone = placesOf(work.replacedBy, index).length;
          const added = work.improvements[index]?.statements ?? 0;
          expect(statements).toHaveLength(work.holderOfStatement.length - gone + added);
        }
      }),
    );
  });

  it("give the same answer in whatever order they are taken", async () => {
    await fc.assert(
      fc.property(worksWithTwoOrders, ({ work, ids, sameIds }) => {
        expect(answerOnceTaken(work, sameIds)).toEqual(answerOnceTaken(work, ids));
      }),
    );
  });

  it("put their statements where the ones they replace stood, and change nothing else", async () => {
    const met = new Set<string | undefined>();
    await fc.assert(
      fc.property(worksWithTwoOrders, ({ work, ids }) => {
        const taken = ids.map((id) => Number(id.slice(1)) - 1);
        expect(intentsOf(answerOnceTaken(work, ids))).toEqual(intentsExpectedOf(work, taken));
        for (const index of taken) met.add(placeOfImprovement(index, work).kind);
      }),
      RUNS_THAT_MEET_EVERY_PLACE,
    );
    expect(met).toEqual(new Set(EVERY_PLACE));
  });
});
