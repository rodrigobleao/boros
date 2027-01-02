import type { Continuation, StepFailure } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { GateSpecSchema } from "../../project/project.ts";
import { type BriefInput, briefOf } from "../brief.ts";
import { briefOfShortMend } from "../brief-of-short-mend.ts";
import type { StartAfterLosses, WorkInCleanFolder } from "../earlier-tries-told.ts";

const input: BriefInput = {
  intent: "Let readers search the catalogue by author.",
  step: 0,
  steps: 1,
  title: "Add the search endpoint",
  instructions: "Expose GET /books?author= and cover it with a test.",
  gates: [],
  guidance: "Leave your changes uncommitted.\n",
};
const GOES_ON: StartAfterLosses = { kind: "goes_on" };
const startsFrom = (startedFrom: "none_of_the_step" | "committed_work" | "work_put_on_trunk") =>
  ({ kind: "starts_clean", startedFrom }) as const;

const CUT_SHORT =
  "An earlier run of this step was cut short. Part of its work may be in this folder: look at what changed before you go on.";
const LOST_AND_PUT_ASIDE =
  "Earlier runs of this step were cut short before they left a report, and what they did was put aside.";
const AS_BEFORE_THE_STEP = `${LOST_AND_PUT_ASIDE} This folder is as it was before the step, and you start the step again.`;
const FROM_THE_COMMIT = `${LOST_AND_PUT_ASIDE} This folder holds the work that was committed before them and nothing else, and you start the step again from there.`;
const FROM_THE_TRUNK = `${LOST_AND_PUT_ASIDE} This folder holds the work of this request as it was before them, and you start the step again from there.`;
const MAY_NOT_HAVE_HEARD =
  "You were cut short, and may not have heard what you were asked last. Part of the work may be in this folder: look at what changed before you go on. You were asked this:";
const GO_ON =
  "You were cut short. Part of the work may be in this folder: look at what changed, and go on with the step from there.";
const LINT = { kind: "gate_failed", gate: "lint", detail: "unused import" } as const;
const LINT_HERE =
  "An earlier run of this step left its work in this folder, and the check lint refused it. The end of what the check printed:\nunused import\nStart from the work that is here and make the checks pass.";
const LINT_PUT_ASIDE =
  "The check lint refused the work of the last attempt at this step. The end of what it printed:\nunused import";
const FINDING = { path: "src/model.ts", problem: "It rounds too early.", evidence: "5.03 and not 5.02." };
const REVIEW: StepFailure = { kind: "review_rejected", findings: [FINDING] };
const REVIEW_HERE =
  "The work of this step is in this folder and passes the checks. A review of it found these problems:\n1. src/model.ts: It rounds too early.";
const FAULT =
  "An earlier run of this step said that what stopped it is outside this folder: The disk is full.\nThe step was taken up again since. See first whether that still stops you.";
const SETTLE = "The work is in this folder, put on top of the trunk as it is now. Where both changed";

function toldAfterGuidance(afterLosses: StartAfterLosses, continues?: Partial<Continuation>, more = {}) {
  const asked = continues && { interrupted: false, ...continues };
  const { opening, followUp } = briefOf({ ...input, ...more, continues: asked, afterLosses });
  const [, told = ""] = opening.split("Leave your changes uncommitted.\n\n");
  return {
    told: told.split("\n\nEnd with your report")[0],
    followUp: followUp?.split("\n\nEnd with your")[0],
  };
}

describe("the brief of a run that goes on after its job was lost", () => {
  it("says that work is there from a run that was cut short, also when no run of the step came before", () => {
    expect(toldAfterGuidance(GOES_ON)).toEqual({ told: CUT_SHORT, followUp: GO_ON });
  });

  it("still tells a new agent the refusal, the findings owed and the fault outside that the lost run had to answer", () => {
    expect(toldAfterGuidance(GOES_ON, { feedback: LINT }).told).toBe(`${LINT_HERE}\n\n${CUT_SHORT}`);
    expect(toldAfterGuidance(GOES_ON, { faultOutside: "The disk is full." }).told).toBe(
      `${FAULT}\n\n${CUT_SHORT}`,
    );
    const { told, followUp } = toldAfterGuidance(GOES_ON, { interrupted: true }, { owed: [FINDING] });
    for (const each of [told, followUp]) expect(each).toContain("1. src/model.ts: It rounds too early.");
    expect(followUp?.startsWith(`${MAY_NOT_HAVE_HEARD}\n\nThe earlier run was answering a review`)).toBe(
      true,
    );
  });

  it("tells an earlier session that it was cut short, and repeats what the lost run was asked", () => {
    const lintAgain =
      "The check lint refused your work. The end of what it printed:\nunused import\nFix it, and run again what of the check can run here.";
    for (const interrupted of [false, true])
      expect(toldAfterGuidance(GOES_ON, { feedback: LINT, session: "s-1", interrupted }).followUp).toBe(
        `${MAY_NOT_HAVE_HEARD}\n\n${lintAgain}`,
      );
    const faultAgain =
      "You said that what stopped you is outside this folder: The disk is full.\nThe step was taken up again since. See first whether that still stops you. Then go on with the step from where you stopped.";
    expect(toldAfterGuidance(GOES_ON, { faultOutside: "The disk is full." }).followUp).toBe(
      `${MAY_NOT_HAVE_HEARD}\n\n${faultAgain}`,
    );
    expect(toldAfterGuidance(GOES_ON, { interrupted: true }).followUp).toBe(GO_ON);
  });

  it("does not say that the folder is as before the step when the lost run had started the step again", () => {
    const { told, followUp } = toldAfterGuidance(GOES_ON, { feedback: LINT, clean: true });
    const startedAgain =
      "What was done before was put aside, and the step was started again in a folder as it was before the step.";
    expect(told).toBe(`${LINT_PUT_ASIDE}\n\n${startedAgain}\n\n${CUT_SHORT}`);
    expect(followUp).toBe(GO_ON);
  });

  it("does not tell the session of a clean start that its work was refused when what was refused was put aside", () => {
    const followUpFrom = (startedFrom: WorkInCleanFolder, feedback: StepFailure) =>
      toldAfterGuidance({ kind: "goes_on", startedFrom }, { feedback }).followUp;
    expect(followUpFrom("none_of_the_step", LINT)).toBe(GO_ON);
    expect(followUpFrom("none_of_the_step", REVIEW)).toBe(GO_ON);
    expect(followUpFrom("committed_work", LINT)).toBe(GO_ON);
    const ofReview = followUpFrom("committed_work", REVIEW);
    expect(ofReview?.startsWith(`${MAY_NOT_HAVE_HEARD}\n\nA review of your work found`)).toBe(true);
  });

  it.each([
    ["committed_work", "the step was started again from the work that was committed."],
    [
      "work_put_on_trunk",
      "the step was started again from the work of this request, put on top of the trunk.\n\nThe work is in this folder, put on top of the trunk as it is now. Where both changed the same lines",
    ],
  ] as const)("says after a clean start where that one began: %s", (startedFrom, words) => {
    const { told } = toldAfterGuidance({ kind: "goes_on", startedFrom }, { feedback: LINT });
    expect(told).toContain(`${LINT_PUT_ASIDE}\n\nWhat was done before was put aside, and ${words}`);
    expect(told?.endsWith(`\n\n${CUT_SHORT}`)).toBe(true);
  });
});

describe("the brief of a run that starts clean after three losses", () => {
  it("says that the step starts again, and not that work is in the folder", () => {
    const clean = startsFrom("none_of_the_step");
    expect(toldAfterGuidance(clean).told).toBe(AS_BEFORE_THE_STEP);
    expect(toldAfterGuidance(clean, { interrupted: true }).told).toBe(AS_BEFORE_THE_STEP);
    expect(toldAfterGuidance(clean, { feedback: LINT }).told).toBe(
      `${LINT_PUT_ASIDE}\n\n${AS_BEFORE_THE_STEP}`,
    );
    expect(toldAfterGuidance(clean, { faultOutside: "The disk is full." }).told).toBe(
      `${FAULT}\n\n${AS_BEFORE_THE_STEP}`,
    );
  });

  it.each([
    ["entry_gates", "the last gates before the trunk, which run on the machine of boros"],
    ["checks_at_remote", "the checks at the project's remote judged the whole change"],
  ] as const)("says who judged the whole change that was put aside: %s", (judgeOfChange, who) => {
    const feedback = { kind: "change_refused", gate: "lint", detail: "unused import" } as const;
    const { told } = toldAfterGuidance(startsFrom("none_of_the_step"), { feedback }, { judgeOfChange });
    expect(told?.startsWith("Every step of this request was done and committed. Then")).toBe(true);
    expect(told).toContain(who);
    const end = `the check lint refused it. The end of what the check printed:\nunused import\n\n${AS_BEFORE_THE_STEP}`;
    expect(told?.endsWith(end)).toBe(true);
  });

  it("tells the findings of a review with the committed work that they are about", () => {
    const { told } = toldAfterGuidance(startsFrom("committed_work"), { feedback: REVIEW });
    expect(told?.startsWith(REVIEW_HERE)).toBe(true);
    expect(told?.endsWith(`\n\n${FROM_THE_COMMIT}`)).toBe(true);
  });

  it.each([
    { kind: "run_failed", why: "No schema." },
    { kind: "past_limit", why: "Too long.", timeWentTo: "model" },
    { kind: "out_of_reach", why: "Only the merge is left." },
    LINT,
  ] as const)("does not say that the work of a try put aside is here: $kind", (feedback) => {
    const { told } = toldAfterGuidance(startsFrom("committed_work"), { feedback });
    expect(told).toMatch(
      /^(The last attempt at this step|The check lint refused the work of the last attempt)/,
    );
    expect(told?.endsWith(`\n\n${FROM_THE_COMMIT}`)).toBe(true);
  });

  it("says once how to settle what clashed when the work is put on the trunk again", () => {
    const clean = startsFrom("work_put_on_trunk");
    const ofClash = toldAfterGuidance(clean, { feedback: { kind: "conflict" } }).told;
    expect(ofClash?.endsWith(`\n\n${FROM_THE_TRUNK}`)).toBe(true);
    const ofGate = toldAfterGuidance(clean, { feedback: LINT }).told;
    expect(ofGate).toContain(`${LINT_PUT_ASIDE}\n\n${FROM_THE_TRUNK}\n\n${SETTLE}`);
    const onNewerTrunk = { marksLeft: [] };
    const ofReview = toldAfterGuidance(clean, { feedback: REVIEW }, { onNewerTrunk }).told;
    expect(ofReview?.endsWith(`\n\n${FROM_THE_TRUNK}`)).toBe(true);
    for (const told of [ofClash, ofGate]) expect(told?.split("<<<<<<<")).toHaveLength(2);
  });
});

describe("the brief of a short mend whose run was lost", () => {
  const gates = [GateSpecSchema.parse({ name: "tests", command: ["pnpm", "test"] })];
  const lines = [{ path: "src/price.ts", line: 12, wrong: "`round();` left out" }];
  const continues: Continuation = {
    interrupted: false,
    feedback: { kind: "change_refused", gate: "mutation", detail: "1 went unnoticed." },
    session: "s-1",
  };
  const briefAfter = (afterLosses: StartAfterLosses) =>
    briefOfShortMend({ mend: { gate: "mutation", lines }, gates, guidance: "Mend.", continues, afterLosses });

  it("names the lines again to the session that is picked up, and to a new one with the work that is there", () => {
    const { opening, followUp } = briefAfter(GOES_ON);
    expect(opening).toContain("src/price.ts, line 12");
    expect(opening).toContain(`Mend.\n\n${CUT_SHORT}\n\nEnd with`);
    expect(followUp?.startsWith(`${MAY_NOT_HAVE_HEARD}\n\nThe check mutation refused the change`)).toBe(true);
    expect(followUp).toMatch(/src\/price\.ts, line 12[\s\S]*\n\nEnd with your report/);
  });

  it.each([
    ["committed_work", FROM_THE_COMMIT],
    ["work_put_on_trunk", FROM_THE_TRUNK],
  ] as const)("says after three losses where it starts again from: %s", (startedFrom, words) => {
    expect(briefAfter(startsFrom(startedFrom)).opening).toContain(`Mend.\n\n${words}\n\nEnd with`);
  });
});
