import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  fittedInterviewAnswerFrom,
  type GivenInterviewAnswer,
  type GivenInterviewPoint,
  type GivenInterviewUnit,
  givenInterviewAnswer,
  givenInterviewPoint,
  givenInterviewUnit,
} from "../../testing/interviews.ts";
import { buildIntentOfUnit, fitInterviewAnswer, orderPointsByCostOfChange } from "../interview-fitting.ts";

const MARK_OF_WHAT_NO_INTENT_HOLDS = "§";
const RUNS_THAT_MEET_EVERY_CAUSE = { numRuns: 1_000 };
const RUNS_THAT_MEET_A_FULL_INTENT = { numRuns: 300 };

const EVERY_CAUSE = [
  "behaviour (it has",
  "decided (it has",
  "units (it has",
  "unsettled (it has",
  "behaviour (an answer with a unit",
  "units (an answer with no unit",
  "units.N.holds (the unit",
  "units.N (the intent",
];

const EVERY_FIELD_THAT_IS_CUT = [
  "understood",
  ...["said", "said.N", "out", "out.N", "behaviour.N", "units.N.why"],
  ...["decided.N.point", "decided.N.taken", "decided.N.reason", "decided.N.source.quote"],
  ...["unsettled.N.what", "unsettled.N.why", "unsettled.N.taken"],
];

function withoutPlaces(name: string): string {
  return name.replace(/\.\d+/, ".N");
}

const pieces = fc.array(fc.constantFrom("word", "é", "😀", " ", "\n", "\t ", ".", "b1", "[cut]"), {
  maxLength: 12,
});

function textAround(most: number, opening = "w"): fc.Arbitrary<string> {
  return fc.oneof(
    { weight: 12, arbitrary: pieces.map((some) => `${opening}${some.join("")}`) },
    { weight: 8, arbitrary: fc.integer({ min: 1, max: most }).map((n) => opening.repeat(n)) },
    { weight: 2, arbitrary: fc.integer({ min: most - 1, max: most + 2 }).map((n) => opening.repeat(n)) },
  );
}

function listAround<Entry>(entry: fc.Arbitrary<Entry>, most: number): fc.Arbitrary<Entry[]> {
  const count = fc.oneof(
    { weight: 20, arbitrary: fc.integer({ min: 0, max: most }) },
    { weight: 2, arbitrary: fc.integer({ min: most, max: most + 2 }) },
  );
  return count.chain((length) => fc.array(entry, { minLength: length, maxLength: length }));
}

const sourceInProject = fc.record({
  kind: fc.constantFrom("code" as const, "rule" as const),
  path: pieces.map((some) => `${MARK_OF_WHAT_NO_INTENT_HOLDS}${some.join("")}`),
  quote: textAround(200, MARK_OF_WHAT_NO_INTENT_HOLDS),
});

const point: fc.Arbitrary<GivenInterviewPoint> = fc.record({
  point: textAround(200, MARK_OF_WHAT_NO_INTENT_HOLDS),
  taken: textAround(300),
  reason: textAround(300, MARK_OF_WHAT_NO_INTENT_HOLDS),
  source: fc.oneof(sourceInProject, fc.constant({ kind: "judgment" as const })),
  change: fc.constantFrom("cheap", "costly", "one-way"),
});

function unitHoldingSomeOf(ids: readonly string[]): fc.Arbitrary<GivenInterviewUnit> {
  const every: fc.Arbitrary<string[]> = fc.constant([...ids]);
  const known: fc.Arbitrary<string[]> =
    ids.length === 0 ? fc.constant([]) : fc.array(fc.constantFrom(...ids), { maxLength: 30 });
  return fc.record({
    name: fc.constantFrom("read-orders", "write-file"),
    why: textAround(300),
    holds: fc.oneof(
      { weight: 30, arbitrary: known },
      { weight: 2, arbitrary: every },
      { weight: 1, arbitrary: known.map((some) => [...some, "b99"]) },
    ),
    after: fc.constantFrom([], ["read-orders"]),
  });
}

function idsOf({ behaviour, decided }: Pick<GivenInterviewAnswer, "behaviour" | "decided">): string[] {
  return [...behaviour.map((_, index) => `b${index + 1}`), ...decided.map((_, index) => `d${index + 1}`)];
}

const answersOfEverySize: fc.Arbitrary<GivenInterviewAnswer> = fc
  .record({ behaviour: listAround(textAround(300), 30), decided: listAround(point, 12) })
  .chain(({ behaviour, decided }) =>
    fc.record({
      understood: textAround(500),
      said: listAround(textAround(200), 10),
      behaviour: fc.constant(behaviour),
      decided: fc.constant(decided),
      out: listAround(textAround(200), 10),
      units: listAround(unitHoldingSomeOf(idsOf({ behaviour, decided })), 8),
      unsettled: listAround(
        fc.record({ what: textAround(200), why: textAround(300), taken: textAround(300) }),
        3,
      ),
    }),
  )
  .map(givenInterviewAnswer);

const answersWithAnIntentAroundItsLimit: fc.Arbitrary<GivenInterviewAnswer> = fc
  .record({ statements: fc.integer({ min: 14, max: 26 }), whyChars: fc.integer({ min: 172, max: 176 }) })
  .map(({ statements, whyChars }) => {
    const full = "w".repeat(300);
    const work = {
      behaviour: Array.from({ length: statements }, () => full),
      decided: Array.from({ length: 26 - statements }, () => givenInterviewPoint({ taken: full })),
    };
    const unit = givenInterviewUnit({ why: "w".repeat(whyChars), holds: idsOf(work) });
    return givenInterviewAnswer({ ...work, units: [unit] });
  });

const answers = fc.oneof(
  { weight: 4, arbitrary: answersOfEverySize },
  { weight: 1, arbitrary: answersWithAnIntentAroundItsLimit },
);

function onOneLine(text: string): string {
  return text.split(/\s/).filter(Boolean).join(" ");
}

function fitTo(text: string, most: number): string {
  const line = onOneLine(text);
  return line.length > most ? `${line.slice(0, most - 6)} [cut]` : line;
}

function intentExpectedOf(unit: GivenInterviewUnit, answer: GivenInterviewAnswer): string {
  const lines = [fitTo(unit.why, 300)];
  for (const [index, statement] of answer.behaviour.entries()) {
    if (unit.holds.includes(`b${index + 1}`)) lines.push(fitTo(statement, 300));
  }
  for (const [index, { taken }] of answer.decided.entries()) {
    if (unit.holds.includes(`d${index + 1}`)) lines.push(fitTo(taken, 300));
  }
  return lines.join("\n");
}

function causesToRefuse(answer: GivenInterviewAnswer): string[] {
  const { behaviour, decided, units, unsettled } = answer;
  const known = idsOf(answer);
  const work = behaviour.length + decided.length;
  return [
    ...(behaviour.length > 30 ? ["behaviour (it has"] : []),
    ...(decided.length > 12 ? ["decided (it has"] : []),
    ...(units.length > 8 ? ["units (it has"] : []),
    ...(unsettled.length > 3 ? ["unsettled (it has"] : []),
    ...(units.length > 0 && behaviour.length === 0 ? ["behaviour (an answer with a unit"] : []),
    ...(units.length === 0 && work > 0 ? ["units (an answer with no unit"] : []),
    ...units.flatMap((unit, index) => [
      ...(unit.holds.some((id) => !known.includes(id)) ? [`units.${index}.holds (the unit`] : []),
      ...(intentExpectedOf(unit, answer).length > 8_000 ? [`units.${index} (the intent`] : []),
    ]),
  ];
}

function textsWithTheirLimits(answer: GivenInterviewAnswer): [field: string, text: string, most: number][] {
  const { understood, said = [], behaviour, decided, out = [], units, unsettled } = answer;
  return [
    ["understood", understood, 500],
    ...said.slice(0, 10).map((text, n): [string, string, number] => [`said.${n}`, text, 200]),
    ...behaviour.map((text, n): [string, string, number] => [`behaviour.${n}`, text, 300]),
    ...decided.flatMap((one, n): [string, string, number][] => [
      [`decided.${n}.point`, one.point, 200],
      [`decided.${n}.taken`, one.taken, 300],
      [`decided.${n}.reason`, one.reason, 300],
      [`decided.${n}.source.quote`, one.source.kind === "judgment" ? "" : one.source.quote, 200],
    ]),
    ...out.slice(0, 10).map((text, n): [string, string, number] => [`out.${n}`, text, 200]),
    ...units.map(({ why }, n): [string, string, number] => [`units.${n}.why`, why, 300]),
    ...unsettled.flatMap(({ what, why, taken }, n): [string, string, number][] => [
      [`unsettled.${n}.what`, what, 200],
      [`unsettled.${n}.why`, why, 300],
      [`unsettled.${n}.taken`, taken, 300],
    ]),
  ];
}

function fieldsToCut(answer: GivenInterviewAnswer): string[] {
  const texts = textsWithTheirLimits(answer).filter(([, text, most]) => onOneLine(text).length > most);
  const lists = (["said", "out"] as const).filter((field) => (answer[field] ?? []).length > 10);
  return [...lists, ...texts.map(([field]) => field)];
}

function answerExpectedOf(given: GivenInterviewAnswer) {
  const { understood, said = [], behaviour, decided, out = [], units, unsettled } = given;
  return {
    ...given,
    understood: fitTo(understood, 500),
    said: said.slice(0, 10).map((text) => fitTo(text, 200)),
    behaviour: behaviour.map((text, n) => ({ id: `b${n + 1}`, statement: fitTo(text, 300) })),
    decided: decided.map(({ point: open, taken, reason, source, change }, n) => ({
      id: `d${n + 1}`,
      point: fitTo(open, 200),
      taken: fitTo(taken, 300),
      reason: fitTo(reason, 300),
      source: source.kind === "judgment" ? source : { ...source, quote: fitTo(source.quote, 200) },
      change,
    })),
    out: out.slice(0, 10).map((text) => fitTo(text, 200)),
    units: units.map((unit) => ({ ...unit, why: fitTo(unit.why, 300), holds: [...new Set(unit.holds)] })),
    unsettled: unsettled.map(({ what, why, taken }) => ({
      what: fitTo(what, 200),
      why: fitTo(why, 300),
      taken: fitTo(taken, 300),
    })),
  };
}

describe("any answer of an interview", () => {
  it("is fitted inside every limit with what was cut named, or refused for exactly its causes", async () => {
    const refusedAlone = new Set<string>();
    const cut = new Set<string>();
    await fc.assert(
      fc.property(answers, (given) => {
        const causes = causesToRefuse(given);
        const reading = fitInterviewAnswer(given);
        if (reading.kind === "refused") {
          expect(causes.filter((cause) => reading.why.includes(cause))).toHaveLength(
            Math.min(causes.length, 3),
          );
          expect(causes).not.toEqual([]);
          if (causes.length === 1) refusedAlone.add(withoutPlaces(causes.join()));
          return;
        }
        expect(causes).toEqual([]);
        const { cutFields, ...answer } = reading.answer;
        expect(answer).toEqual(answerExpectedOf(given));
        expect([...cutFields].sort()).toEqual(fieldsToCut(given).sort());
        for (const field of cutFields) cut.add(withoutPlaces(field));
      }),
      RUNS_THAT_MEET_EVERY_CAUSE,
    );
    expect(refusedAlone).toEqual(new Set(EVERY_CAUSE));
    expect(cut).toEqual(new Set(EVERY_FIELD_THAT_IS_CUT));
  });

  it("is refused with a reason when it is anything else", async () => {
    await fc.assert(
      fc.property(fc.anything(), (given) => {
        expect(fitInterviewAnswer(given)).toEqual({
          kind: "refused",
          why: expect.stringMatching(
            /^The interview ended without the answer that was asked\. What was wrong: ./,
          ),
        });
      }),
    );
  });
});

describe("the intent of any unit", () => {
  it("is its reason, its statements and what is taken for its points, and fits an intent", async () => {
    const lengths = new Set<number>();
    await fc.assert(
      fc.property(answers, (given) => {
        const reading = fitInterviewAnswer(given);
        fc.pre(reading.kind === "fitted" && given.units.length > 0);
        const { answer } = reading;
        const intents = answer.units.map((unit) => buildIntentOfUnit(unit, answer));
        expect(intents).toEqual(given.units.map((unit) => intentExpectedOf(unit, given)));
        for (const intent of intents) {
          expect(intent.length).toBeLessThanOrEqual(8_000);
          expect(intent).not.toContain(MARK_OF_WHAT_NO_INTENT_HOLDS);
          lengths.add(intent.length);
        }
      }),
      RUNS_THAT_MEET_A_FULL_INTENT,
    );
    expect(Math.max(...lengths)).toBe(8_000);
  });
});

describe("the points of any answer as they are shown", () => {
  it("are the same points by what they cost to change, and as they were given inside one cost", async () => {
    const costs = ["one-way", "costly", "cheap"];
    await fc.assert(
      fc.property(fc.array(point, { maxLength: 12 }), (decided) => {
        const given = fittedInterviewAnswerFrom(givenInterviewAnswer({ decided })).decided;
        const shown = orderPointsByCostOfChange(given);
        expect(shown).toHaveLength(given.length);
        expect(new Set(shown)).toEqual(new Set(given));
        const places = shown.map((one) => costs.indexOf(one.change) * 100 + given.indexOf(one));
        expect(places).toEqual([...places].sort((one, other) => one - other));
      }),
    );
  });
});
