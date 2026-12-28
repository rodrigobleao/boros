import { PlanSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { replanBriefOf } from "../../recovery/replan-brief.ts";
import { NO_RUN_IN_THE_LOG } from "../../testing/run-times.ts";
import { briefOf } from "../brief.ts";

const feedback = { kind: "change_refused", gate: "mutation", detail: "survived: search.ts:12" } as const;
const TOLD = [
  "Every step of this request was done and committed. Then the checks at the project's remote judged the whole change, and the check mutation refused it. The end of what the check printed:",
  "survived: search.ts:12",
].join("\n");
const MEND =
  "The work of every step is in this folder. Start from it and make the checks pass, whichever step the refused lines are of.";

describe("a whole change that the checks at the remote refused", () => {
  it("is told to a new agent and to the same hands as work of every step, to go on from", () => {
    const { opening, followUp } = briefOf({
      intent: "Let readers search the catalogue by author.",
      step: 1,
      steps: 2,
      title: "Add the search page",
      instructions: "Show what the search finds.",
      gates: [],
      guidance: "Leave your changes uncommitted.\n",
      continues: { interrupted: false, feedback, session: "s-1" },
    });
    const told = `${TOLD}\n${MEND}\n\nEnd with your report`;
    expect(opening).toContain(`Leave your changes uncommitted.\n\n${told}`);
    expect(followUp?.startsWith(told)).toBe(true);
  });

  it("is told to whoever plans the rest again, with nothing to mend", () => {
    const told = replanBriefOf({
      intent: "Let readers search the catalogue by author.",
      plan: PlanSchema.parse([{ title: "Add the search page", instructions: "Show what it finds." }]),
      step: 0,
      trunk: "main",
      gates: [],
      guidance: "Use as few steps as the work has.\n",
      runTimes: NO_RUN_IN_THE_LOG,
      feedback,
    });
    expect(told).toContain(`\n\n${TOLD}\n`);
    expect(told).not.toContain(MEND);
  });
});
