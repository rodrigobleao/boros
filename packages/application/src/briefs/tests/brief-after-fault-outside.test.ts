import type { Continuation } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type BriefInput, briefOf } from "../brief.ts";

const FAULT = "Every program ends with exit code 134 before it prints anything.";
const step: BriefInput = {
  intent: "Let readers search the catalogue by author.",
  step: 0,
  steps: 1,
  title: "Add the search endpoint",
  instructions: "Expose GET /books?author= and cover it with a test.",
  gates: [],
  guidance: "Leave your changes uncommitted.\n",
};
const continues: Continuation = { interrupted: false, faultOutside: FAULT, session: "s-1" };

const TOLD_TO_A_NEW_AGENT = [
  `An earlier run of this step said that what stopped it is outside this folder: ${FAULT}`,
  "The step was taken up again since. See first whether that still stops you. Part of its work may be in this folder: look at what changed before you go on.",
].join("\n");
const TOLD_TO_THE_SAME_AGENT = [
  `You said that what stopped you is outside this folder: ${FAULT}`,
  "The step was taken up again since. See first whether that still stops you. Then go on with the step from where you stopped.",
].join("\n");
const REPORT = "End with your report: whether the step is done";

describe("the brief of a run that goes on after one that something outside its folder stopped", () => {
  it.each([
    { when: "nothing else happened since", cutShort: false },
    { when: "a run taken up since was cut short too", cutShort: true },
  ])(
    "says what stopped it and that the step was taken up, and not that it was cut short, when $when",
    ({ cutShort }) => {
      const { opening, followUp } = briefOf({ ...step, continues: { ...continues, interrupted: cutShort } });
      expect(opening).toContain(`Leave your changes uncommitted.\n\n${TOLD_TO_A_NEW_AGENT}\n\n${REPORT}`);
      expect(followUp?.startsWith(`${TOLD_TO_THE_SAME_AGENT}\n\n${REPORT}`)).toBe(true);
      expect(`${opening}${followUp}`).not.toContain("cut short");
    },
  );

  it("tells a new agent also what refused the work before, which its own agent already heard", () => {
    const feedback = { kind: "gate_failed", gate: "lint", detail: "unused import" } as const;
    const { opening, followUp } = briefOf({ ...step, continues: { ...continues, feedback } });
    expect(opening).toContain(`make the checks pass.\n\n${TOLD_TO_A_NEW_AGENT}`);
    expect(opening).toContain("the check lint refused it");
    expect(followUp).not.toContain("lint");
  });

  it("goes on in its own session when it had started the step again after others", () => {
    const { opening, followUp } = briefOf({ ...step, continues: { ...continues, clean: true } });
    expect(opening).toContain(`you start the step again.\n\n${TOLD_TO_A_NEW_AGENT}`);
    expect(followUp).toContain(TOLD_TO_THE_SAME_AGENT);
  });
});
