import { describe, expect, it } from "vitest";
import {
  atSecondStep,
  DIAGNOSER_ROUTE,
  LADDER_ENDS,
  LADDER_LIMITS,
  type LadderEnd,
  ladderEndAfter,
  PLANNER_OF_LADDER,
  roundClashedIn,
  roundRefusedOn,
} from "../../testing/ladder-end.ts";
import { askOf } from "../../testing/walk.ts";
import { EffectSchema, effectsOf } from "../effects.ts";

const askedBy = ({ asked, question }: LadderEnd) => effectsOf(asked, question);
const FIRST_STEP_DONE = { step: 0, title: "Add the file" };
const NOTHING_ELSE_MOVED = { steps: [FIRST_STEP_DONE], findings: [], checks: [], refusals: [] };
const GAVE_UP = { kind: "run_failed", why: "it does not build" };
const REFUSED = { kind: "gate_failed", gate: "tests", detail: "src/a.ts:1 is wrong" };
const CHANGE_REFUSED = { kind: "change_refused", gate: "lint", detail: "src/b.ts:2 is wrong" };
const CLASHED = { kind: "conflict", clashing: { count: 1, paths: ["src/c.ts"] } };

describe("the effect that asks an analyst about a step that used every rung of the ladder", () => {
  it.each([
    ["running", LADDER_ENDS.running, GAVE_UP, PLANNER_OF_LADDER, [FIRST_STEP_DONE]],
    ["verifying", LADDER_ENDS.verifying, REFUSED, PLANNER_OF_LADDER, [FIRST_STEP_DONE]],
    [
      "checking",
      LADDER_ENDS.checking,
      CHANGE_REFUSED,
      PLANNER_OF_LADDER,
      [FIRST_STEP_DONE, { step: 1, title: "Use the file" }],
    ],
    [
      "integrating",
      LADDER_ENDS.integrating,
      CLASHED,
      PLANNER_OF_LADDER,
      [FIRST_STEP_DONE, { step: 1, title: "Use the file" }],
    ],
    ["diagnosing", LADDER_ENDS.diagnosing, GAVE_UP, DIAGNOSER_ROUTE, [FIRST_STEP_DONE]],
    ["replanning", LADDER_ENDS.replanning, REFUSED, PLANNER_OF_LADDER, [FIRST_STEP_DONE]],
  ])(
    "is one, and holds the step, the request, the route, the failure, what moved and whether it may go on: %s",
    (_status, end, feedback, route, steps) => {
      const effects = askedBy(end);
      expect(effects).toStrictEqual([
        {
          kind: "AnalyzeLadderEnd",
          ask: askOf(end.asked),
          step: 1,
          attempt: 2,
          title: "Use the file",
          instructions: "Call it.",
          intent: "a request",
          steps: 2,
          route,
          feedback,
          moved: { ...NOTHING_ELSE_MOVED, steps },
          goOn: "may_be_answered",
        },
      ]);
      expect(EffectSchema.parse(effects[0])).toStrictEqual(effects[0]);
    },
  );

  it("holds the refusals of other lines, of a check and of a clash, and is read as it was asked", () => {
    const rounds = [...roundRefusedOn("src/a.ts:1 is wrong"), ...roundClashedIn("src/b.ts", "src/c.ts")];
    const [effect] = askedBy(ladderEndAfter(LADDER_LIMITS, atSecondStep(LADDER_LIMITS), ...rounds));
    const clash = { kind: "clash", step: 1, lines: ["src/b.ts", "src/c.ts"] };
    expect(effect).toMatchObject({ moved: { checks: ["tests"], refusals: [clash] } });
    expect(EffectSchema.parse(effect)).toStrictEqual(effect);

    const other = [...roundRefusedOn("src/a.ts:1 is wrong"), ...roundRefusedOn("src/b.ts:2 is wrong")];
    const [ofCheck] = askedBy(ladderEndAfter(LADDER_LIMITS, atSecondStep(LADDER_LIMITS), ...other));
    const refusal = { kind: "gate", gate: "tests", step: 1, lines: ["src/b.ts:2"] };
    expect(ofCheck).toMatchObject({ moved: { checks: [], refusals: [refusal] } });
    expect(EffectSchema.parse(ofCheck)).toStrictEqual(ofCheck);
  });

  const [asked] = askedBy(LADDER_ENDS.verifying);
  const isRead = (changed: object) => EffectSchema.safeParse({ ...asked, ...changed }).success;
  const isReadWithRefusal = (refusal: object) =>
    isRead({ moved: { ...NOTHING_ELSE_MOVED, refusals: [refusal] } });
  const ofGate = { kind: "gate", gate: "tests", step: 1, lines: ["src/b.ts:2"] };

  it.each(["may_be_answered", "nothing_moved", "let_go_on_already"])(
    "is read with each word that is said of a go on: %s",
    (goOn) => {
      expect(EffectSchema.parse({ ...asked, goOn })).toStrictEqual({ ...asked, goOn });
    },
  );

  it.each([
    ["no failure", { feedback: undefined }],
    ["a failure that no analyst is asked about", { feedback: { kind: "out_of_reach", why: "no" } }],
    ["nothing said of what moved", { moved: undefined }],
    ["no list of refusals", { moved: { ...NOTHING_ELSE_MOVED, refusals: undefined } }],
    ["nothing said of a go on", { goOn: undefined }],
    ["another word on a go on", { goOn: "perhaps" }],
  ])("is not read with %s", (_what, wrong) => {
    expect(isRead({})).toBe(true);
    expect(isRead(wrong)).toBe(false);
  });

  it.each([
    ["of a check with no name", { ...ofGate, gate: "" }],
    ["of a check that is not said", { ...ofGate, gate: undefined }],
    ["of a step before the first", { ...ofGate, step: -1 }],
    ["of a line that is empty", { ...ofGate, lines: [""] }],
    ["of no lines at all", { ...ofGate, lines: undefined }],
    ["of a run, which names no line and never counts as moved", { kind: "run", step: 1, lines: [] }],
  ])("is not read with a refusal %s", (_what, wrong) => {
    expect(isReadWithRefusal(ofGate)).toBe(true);
    expect(isReadWithRefusal({ kind: "clash", step: 0, lines: [] })).toBe(true);
    expect(isReadWithRefusal(wrong)).toBe(false);
  });
});
