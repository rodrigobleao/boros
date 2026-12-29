import { MAX_AFTER_STREAMS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  givenInterviewAnswer,
  givenInterviewImprovement,
  givenInterviewMarketEntry,
  givenInterviewPoint,
  givenInterviewStage,
  givenInterviewUnit,
} from "../../testing/interviews.ts";
import { zodSays } from "../../testing/zod-says.ts";
import { InterviewAnswerSchema, MAX_UNITS } from "../interview-answer.ts";

const BLANK = "the text is blank";

describe("the answer of an interview as it is read", () => {
  it("may be over every length and every count", () => {
    const long = "x".repeat(10_000);
    const given = givenInterviewAnswer({
      understood: long,
      said: Array.from({ length: 50 }, () => long),
      behaviour: Array.from({ length: 50 }, () => long),
      decided: Array.from({ length: 50 }, () => givenInterviewPoint({ taken: long })),
      improvements: Array.from({ length: 50 }, () =>
        givenInterviewImprovement({ better: long, statements: Array.from({ length: 50 }, () => long) }),
      ),
      examined: Array.from({ length: 50 }, () => long),
      market: Array.from({ length: 50 }, () => givenInterviewMarketEntry({ does: long })),
      stages: Array.from({ length: 50 }, () => givenInterviewStage({ ends: long })),
      units: Array.from({ length: 50 }, () => givenInterviewUnit({ why: long })),
    });
    expect(InterviewAnswerSchema.parse(given)).toEqual(given);
  });

  it("has nothing in said, in out and in what a unit comes after when they are left out", () => {
    const { said: _said, out: _out, ...rest } = givenInterviewAnswer();
    const { after: _after, ...unit } = givenInterviewUnit();
    const read = InterviewAnswerSchema.parse({ ...rest, units: [unit] });
    expect(read).toEqual({ ...rest, said: [], out: [], units: [{ ...unit, after: [] }] });
  });

  it.each([
    ...["asks", "understood", "behaviour", "decided", "improvements", "examined", "market", "stages"],
    ...["units", "unsettled"],
  ])("is refused without %s", (field) => {
    const read = InterviewAnswerSchema.safeParse({ ...givenInterviewAnswer(), [field]: undefined });
    expect(read.error?.issues.map(({ path }) => path)).toEqual([[field]]);
  });

  it("is of a project, a feature, a fix or upkeep, and of nothing else", () => {
    const readKind = (asks: string) =>
      InterviewAnswerSchema.safeParse({ ...givenInterviewAnswer(), asks }).data?.asks;
    expect(["project", "feature", "fix", "upkeep", "question"].map(readKind)).toEqual([
      ...["project", "feature", "fix", "upkeep"],
      undefined,
    ]);
  });

  it.each(["asked", "better", "reason", "source", "cost", "replaces", "statements"])(
    "is refused when an improvement has no %s",
    (field) => {
      const improvements = [{ ...givenInterviewImprovement(), [field]: undefined }];
      const read = InterviewAnswerSchema.safeParse({ ...givenInterviewAnswer(), improvements });
      expect(read.error?.issues.map(({ path }) => path)).toEqual([["improvements", 0, field]]);
    },
  );

  it("is refused when an improvement has an empty list of statements, and not when it replaces nothing", () => {
    const none = givenInterviewAnswer({ improvements: [givenInterviewImprovement({ statements: [] })] });
    expect(zodSays(InterviewAnswerSchema, none, "improvements.0.statements")).toBe(
      "an improvement has at least one statement",
    );
    const adds = givenInterviewAnswer({ improvements: [givenInterviewImprovement({ replaces: [] })] });
    expect(InterviewAnswerSchema.parse(adds)).toEqual(adds);
  });

  it("is refused when what others do rests on anything but a page", () => {
    const rule = { kind: "rule", path: "AGENTS.md", quote: "the words" };
    for (const source of [{ kind: "judgment" }, rule]) {
      const market = [{ ...givenInterviewMarketEntry(), source }];
      const read = InterviewAnswerSchema.safeParse({ ...givenInterviewAnswer(), market });
      expect(read.error?.issues.map(({ path }) => path)).toContainEqual(["market", 0, "source", "kind"]);
    }
  });

  it("is refused when a unit does not say what it holds", () => {
    const { holds: _holds, ...unit } = givenInterviewUnit();
    const read = InterviewAnswerSchema.safeParse({ ...givenInterviewAnswer(), units: [unit] });
    expect(read.error?.issues.map(({ path }) => path)).toEqual([["units", 0, "holds"]]);
  });

  it("has every text on one line, and a path as it was written", () => {
    const path = " docs/two  spaces.md";
    const read = InterviewAnswerSchema.parse(
      givenInterviewAnswer({
        behaviour: ["\n In one case,\r\n\tthis  is seen. \n"],
        decided: [givenInterviewPoint({ source: { kind: "rule", path, quote: "two\n  lines" } })],
      }),
    );
    expect(read.behaviour).toEqual(["In one case, this is seen."]);
    expect(read.decided[0]?.source).toEqual({ kind: "rule", path, quote: "two lines" });
  });

  it("drops a question, and a path and a quote that judgment does not have", () => {
    const source = { kind: "judgment", path: "src/export.ts", quote: "the words" };
    const read = InterviewAnswerSchema.parse({
      ...givenInterviewAnswer(),
      question: "Which month?",
      decided: [{ ...givenInterviewPoint(), source }],
    });
    const decided = [givenInterviewPoint({ source: { kind: "judgment" } })];
    expect(read).toEqual(givenInterviewAnswer({ decided }));
  });

  it.each(["path", "quote"])("is refused when a source in the project has no %s, or a blank one", (field) => {
    const answerWith = (given: string | undefined) => ({
      ...givenInterviewAnswer(),
      decided: [
        { ...givenInterviewPoint(), source: { kind: "code", path: "a.ts", quote: "a", [field]: given } },
      ],
    });
    const where = ["decided", 0, "source", field];
    const missing = InterviewAnswerSchema.safeParse(answerWith(undefined));
    expect(missing.error?.issues.map(({ path }) => path)).toEqual([where]);
    expect(zodSays(InterviewAnswerSchema, answerWith(" \n "), where.join("."))).toBe(BLANK);
  });

  it.each([
    { field: "understood", changed: { understood: " " } },
    { field: "said.0", changed: { said: ["\n"] } },
    { field: "behaviour.0", changed: { behaviour: [""] } },
    { field: "decided.0.point", changed: { decided: [givenInterviewPoint({ point: "\t" })] } },
    { field: "decided.0.taken", changed: { decided: [givenInterviewPoint({ taken: "" })] } },
    { field: "decided.0.reason", changed: { decided: [givenInterviewPoint({ reason: " " })] } },
    ...(["asked", "better", "reason", "cost", "unit"] as const).map((name) => ({
      field: `improvements.0.${name}`,
      changed: { improvements: [givenInterviewImprovement({ [name]: " " })] },
    })),
    ...(["replaces", "statements"] as const).map((name) => ({
      field: `improvements.0.${name}.0`,
      changed: { improvements: [givenInterviewImprovement({ [name]: [" "] })] },
    })),
    { field: "examined.0", changed: { examined: [" "] } },
    { field: "market.0.does", changed: { market: [givenInterviewMarketEntry({ does: " " })] } },
    { field: "out.0", changed: { out: [" "] } },
    ...(["name", "ends", "why"] as const).map((name) => ({
      field: `stages.0.${name}`,
      changed: { stages: [givenInterviewStage({ [name]: " " })] },
    })),
    { field: "units.0.name", changed: { units: [givenInterviewUnit({ name: " " })] } },
    { field: "units.0.why", changed: { units: [givenInterviewUnit({ why: " " })] } },
    { field: "units.0.holds.0", changed: { units: [givenInterviewUnit({ holds: [" "] })] } },
    { field: "units.0.after.0", changed: { units: [givenInterviewUnit({ after: [" "] })] } },
    { field: "unsettled.0.what", changed: { unsettled: [{ what: " ", why: "a", taken: "a" }] } },
    { field: "unsettled.0.why", changed: { unsettled: [{ what: "a", why: " ", taken: "a" }] } },
    { field: "unsettled.0.taken", changed: { unsettled: [{ what: "a", why: "a", taken: " " }] } },
  ])("is refused when $field is blank", ({ field, changed }) => {
    expect(zodSays(InterviewAnswerSchema, givenInterviewAnswer(changed), field)).toBe(BLANK);
  });
});

describe("a request opened for a unit of an accepted answer", () => {
  it("may name as many streams as an accepted answer of an interview opens units", () => {
    expect(MAX_AFTER_STREAMS).toBeGreaterThanOrEqual(MAX_UNITS);
  });
});
