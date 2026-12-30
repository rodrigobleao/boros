import {
  type Diagnosis,
  type Feedback,
  type GateFailure,
  MAX_DIAGNOSIS_ADVICE_CHARS,
  MAX_DIAGNOSIS_CAUSE_CHARS,
  MAX_DIAGNOSIS_EVIDENCE_CHARS,
  MAX_FINDING_CHARS,
  MAX_FINDING_PATH_CHARS,
  MAX_FINDINGS,
  MAX_GATE_NAME_CHARS,
  MAX_INSTRUCTIONS_CHARS,
  MAX_INTENT_CHARS,
  MAX_REMOTE_REFUSAL_DETAIL_CHARS,
  MAX_STEPS,
  MAX_SUMMARY_CHARS,
  MAX_TITLE_CHARS,
  MS_PER_MINUTE,
  PartOfRequestSchema,
} from "@boros/kernel";
import { filled, fullPlanOf } from "@boros/kernel/testing";
import { describe, expect, it } from "vitest";
import { BriefSchema } from "../../agent/run-contract.ts";
import type { RunTimes } from "../../agent/run-times.ts";
import { planBriefOf } from "../../planning/plan-brief.ts";
import { GateSpecSchema } from "../../project/project.ts";
import { diagnoseBriefOf } from "../../recovery/diagnose-brief.ts";
import { replanBriefOf } from "../../recovery/replan-brief.ts";
import { briefOf } from "../brief.ts";
import { joinDesignNotes } from "../design-notes.ts";

const intent = filled("Sell books. Refs #2298.", MAX_INTENT_CHARS);
const notes = ["catalogue", "search", "prices"].map((name) => {
  const path = `docs/design/${name}.md`;
  return { path, text: filled(`The words of ${path}.`, 30_001) };
});
const designNotes = joinDesignNotes(notes, 30_000);
const guidance = filled("Leave style to the linter.", 5_000);
const gates = Array.from({ length: 12 }, (_, index) =>
  GateSpecSchema.parse({ name: filled(`gate-${index}-`, MAX_GATE_NAME_CHARS), command: ["run-the-tests"] }),
);
const refusals: GateFailure[] = gates.map(({ name }) => ({
  kind: "gate_failed",
  gate: name,
  detail: filled("FAIL store.test.ts", MAX_REMOTE_REFUSAL_DETAIL_CHARS),
}));
const findings = Array.from({ length: MAX_FINDINGS }, (_, index) => ({
  path: filled(`src/model-${index}.ts`, MAX_FINDING_PATH_CHARS),
  line: 12,
  problem: filled(`Problem ${index}.`, MAX_FINDING_CHARS),
  evidence: filled(`Evidence ${index}.`, MAX_FINDING_CHARS),
}));
const feedback: Feedback = { kind: "review_rejected", findings };
const askedAtLadderEnd: Feedback = {
  kind: "asked_by_analyst",
  why: filled("The step asks for two things at once.", MAX_SUMMARY_CHARS),
  ladderEndedOn: {
    kind: "gate_failed",
    gate: filled("gate-", MAX_GATE_NAME_CHARS),
    detail: filled("FAIL store.test.ts", MAX_REMOTE_REFUSAL_DETAIL_CHARS),
  },
};
const diagnosis: Diagnosis = {
  cause: filled("The cause.", MAX_DIAGNOSIS_CAUSE_CHARS),
  evidence: filled("The evidence.", MAX_DIAGNOSIS_EVIDENCE_CHARS),
  advice: filled("The advice.", MAX_DIAGNOSIS_ADVICE_CHARS),
};
const lastPartOfMostParts = PartOfRequestSchema.parse({
  original: "sell-books",
  number: MAX_STEPS,
  count: MAX_STEPS,
});

const runTimes: RunTimes = {
  limitMs: 240 * MS_PER_MINUTE,
  runs: 10_000,
  medianMs: 120 * MS_PER_MINUTE,
  runsHeldAgainstLimit: 10_000,
  runsPastLimit: 9_999,
};

const longPaths = (files: number) =>
  Array.from({ length: files }, (_, index) => filled(`src/${index}/`, 1_024));

describe("the largest brief with what boros does by itself in it", () => {
  it("parses for a planner that is given a map", () => {
    const map = filled("shop/", 6_000);
    const maxStepsPerStream = MAX_STEPS - 1;
    const opening = planBriefOf({ intent, designNotes, gates, guidance, map, runTimes, maxStepsPerStream });

    expect(opening).toContain(intent);
    expect(opening).toContain(designNotes);
    expect(BriefSchema.safeParse({ opening }).data).toEqual({ opening });
  });

  it.each([
    ["for a review", feedback],
    ["for its analyst at the end of the ladder", askedAtLadderEnd],
  ])("parses for a planner that plans again every step of a full plan %s", (_for, failure) => {
    const plan = fullPlanOf(MAX_STEPS);
    const opening = replanBriefOf({
      intent,
      plan,
      step: 0,
      part: lastPartOfMostParts,
      maxStepsPerStream: MAX_STEPS - 1,
      trunk: "main",
      gates,
      guidance,
      feedback: failure,
      diagnosis,
      refusals,
      runTimes,
    });

    expect(opening).toContain(intent);
    expect(BriefSchema.safeParse({ opening }).data).toEqual({ opening });
  });

  it("parses for whoever finds out why a step fails, after as many attempts as a step may have", () => {
    const why = filled("It does not build.", MAX_SUMMARY_CHARS);
    const attempts = Array.from({ length: 100 }, (_, index) => ({
      attempt: index + 1,
      by: "fake",
      stopped: { kind: "run_failed", why } as const,
    }));
    const opening = diagnoseBriefOf({
      intent,
      step: 0,
      steps: MAX_STEPS,
      title: filled("Add the model", MAX_TITLE_CHARS),
      instructions: filled("Create the model.", MAX_INSTRUCTIONS_CHARS),
      gates,
      guidance,
      feedback: { kind: "run_failed", why },
      attempts,
    });

    expect(opening).toContain(intent);
    expect(BriefSchema.safeParse({ opening }).data).toEqual({ opening });
  });

  it("parses for a run that answers a review after many refusals", () => {
    const brief = briefOf({
      intent,
      step: 0,
      steps: MAX_STEPS,
      title: filled("Add the model", MAX_TITLE_CHARS),
      instructions: filled("Create the model.", MAX_INSTRUCTIONS_CHARS),
      designNotes,
      gates,
      setup: gates,
      generated: longPaths(20),
      guidance,
      continues: { interrupted: false, feedback, session: "s-1" },
      diagnosis,
      refusals,
      onNewerTrunk: {
        marksLeft: longPaths(15).map((path) => ({ path, line: 100_000, text: filled("<<<<<<< ", 60) })),
      },
    });

    expect(brief.opening).toContain(intent);
    expect(brief.opening).toContain(designNotes);
    expect(BriefSchema.safeParse(brief).data).toEqual(brief);
  });

  it("parses for a run that answers the remote refusing lines of every step of a full plan", () => {
    const plan = fullPlanOf(MAX_STEPS);
    const writtenBySteps = plan.map((_, step) => step);
    const detail = filled("FAIL store.test.ts", MAX_REMOTE_REFUSAL_DETAIL_CHARS);
    const refused: Feedback = { kind: "change_refused", gate: "mutation", detail, writtenBySteps };
    const brief = briefOf({
      intent,
      step: MAX_STEPS - 1,
      steps: MAX_STEPS,
      title: filled("Add the model", MAX_TITLE_CHARS),
      instructions: filled("Create the model.", MAX_INSTRUCTIONS_CHARS),
      designNotes,
      gates,
      setup: gates,
      guidance,
      continues: { interrupted: false, feedback: refused, session: "s-1" },
      refusedWhole: { trunk: "main", plan },
    });

    expect(brief.followUp).toContain(`${MAX_STEPS}. ${plan.at(-1)?.title}`);
    expect(BriefSchema.safeParse(brief).data).toEqual(brief);
  });
});

describe("the brief of a run that is asked nothing", () => {
  it("stays small: the frame around the step is a few hundred characters", () => {
    const asked = { intent: "", step: 0, steps: 1, title: "", instructions: "", guidance: "" };
    const oneCheck = [
      GateSpecSchema.parse({ name: "tests", command: ["pnpm", "test", "--filter", "my app"] }),
    ];
    expect(briefOf({ ...asked, gates: oneCheck }).opening.length).toBeLessThan(1_100);
  });
});
