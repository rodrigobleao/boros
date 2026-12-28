import { PlanSchema, type StepFailure } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type BriefInput, briefOf } from "../../briefs/brief.ts";
import type { FailedAttempt } from "../../log/history.ts";
import { GateSpecSchema } from "../../project/project.ts";
import { NO_RUN_IN_THE_LOG, toldOfOneRun } from "../../testing/run-times.ts";
import { type DiagnoseBriefInput, diagnoseBriefOf } from "../diagnose-brief.ts";
import { type ReplanBriefInput, replanBriefOf } from "../replan-brief.ts";

const NOT_GIVEN =
  "A check that needs what this run is not given, such as a port, the list of processes or a place to write, fails here for that reason and not for the step's.";

const gates = [GateSpecSchema.parse({ name: "tests", command: ["pnpm", "test"] })];
const step: BriefInput = {
  intent: "Let readers search the catalogue by author.",
  step: 0,
  steps: 1,
  title: "Add the search endpoint",
  instructions: "Expose GET /books?author= and cover it with a test.",
  gates,
  guidance: "Leave your changes uncommitted.\n",
};

const DONE_BY_BOROS = [
  "boros makes the branch, commits each step and merges the work into the trunk by itself.",
  "boros writes the commit message of each step from its title, and ends it with a line for each `Refs #<n>` that the request asks for, and none that closes an issue.",
  "Whoever carries out a step can do none of this, so plan no step whose only work is one of these things.",
].join("\n");
const HERE =
  "The work of the last attempt is in this folder, not committed: `git status` and `git diff` show it. It will be put aside: whoever tries the step next starts it again from the last commit that passed, without this work, and is told what you answer.";
const RUNS =
  "A run of a step writes files in its folder and cannot commit. The checks are run on its work after it ends, and the step is committed as one commit when they pass. So advice that asks for a commit, or for anything else a run cannot do, cannot be followed. When the step cannot pass as it is asked, say so and say what it needs: a new plan of the step may follow.";
const DIAGNOSED =
  "Someone who read the work of the first tries at this step, and wrote none, says why they did not pass. It was said before any later try, and knows nothing of what the checks answered since:";
const PUT_ASIDE =
  "That work was put aside. This folder is as it was before the step, and you start the step again.";
const REPORT =
  "End with your report: whether the step is done, you are blocked because the work itself cannot be done, what is left";
const finding = { path: "src/a.ts", line: 3, problem: "It rounds too early.", evidence: "f(1.5) gives 1." };
const diagnosis = {
  cause: "The step asks for cents and the model keeps dollars.",
  evidence: "src/model.ts:12 multiplies by 100.",
  advice: "Keep cents from the first line.",
};

const STOPPED: [string, StepFailure, string][] = [
  [
    "a run that gave up",
    { kind: "run_failed", why: "The schema file is missing." },
    "The last attempt at this step stopped and said: The schema file is missing.",
  ],
  [
    "a run that passed its time limit",
    { kind: "past_limit", why: "The limit was 60 minutes.", timeWentTo: "model" },
    "The last attempt at this step passed its time limit and was stopped, and most of its time went to the model, not to commands and waiting. Its runtime said: The limit was 60 minutes.",
  ],
  [
    "a run whose only work left was out of its reach",
    { kind: "out_of_reach", why: "Only the commit message is left." },
    "The last attempt at this step said that the only work left in it is outside what a run may change: Only the commit message is left.",
  ],
  [
    "work that a check refused",
    { kind: "gate_failed", gate: "tests", detail: "expected 2, got 3" },
    "The check tests refused the work of the last attempt at this step. The end of what it printed:\nexpected 2, got 3",
  ],
  [
    "work that a review sent back",
    { kind: "review_rejected", findings: [finding] },
    "A review of the work of this step found these problems:\n1. src/a.ts:3: It rounds too early.\n   What shows it: f(1.5) gives 1.",
  ],
  [
    "work that the trunk refused",
    { kind: "conflict" },
    "The work of this step was done, and then the trunk took other work that changed the same lines.",
  ],
  [
    "work that broke on top of a trunk that moved",
    { kind: "broken_after_rebase", gate: "tests", detail: "expected 2, got 3" },
    "The work of this request was done, checked and read. Then the trunk took other work and moved under it, and the work was put on top of the trunk as it is now, with no clash of lines. There the check tests refused it. The end of what the check printed:\nexpected 2, got 3",
  ],
  [
    "a whole change that the checks at the remote refused",
    { kind: "change_refused", gate: "mutation", detail: "survived: search.ts:12" },
    "Every step of this request was done and committed. Then the checks at the project's remote judged the whole change, and the check mutation refused it. The end of what the check printed:\nsurvived: search.ts:12",
  ],
];

describe("the brief of a run that starts a step again", () => {
  it.each(STOPPED)("says what stopped %s, and that the work was put aside", (_what, feedback, told) => {
    const { opening, followUp } = briefOf({
      ...step,
      continues: { interrupted: false, feedback, clean: true },
    });
    expect(opening).toContain(`Leave your changes uncommitted.\n\n${told}\n${PUT_ASIDE}\n\n${REPORT}`);
    expect(opening).not.toContain("is in this folder");
    expect(followUp).toBeUndefined();
  });

  it("tells the same hands what came back, as before, when the work was not put aside", () => {
    const feedback = { kind: "run_failed", why: "The schema file is missing." } as const;
    const { opening, followUp } = briefOf({
      ...step,
      continues: { interrupted: false, feedback, clean: false },
    });
    expect(opening).toContain("An earlier run of this step stopped and said: The schema file is missing.");
    expect(opening).not.toContain("put aside");
    expect(followUp).toContain("Your last run stopped and said");
  });

  it("goes on in its own session when it was cut short after it had started again", () => {
    const feedback = { kind: "run_failed", why: "The schema file is missing." } as const;
    const { opening, followUp } = briefOf({
      ...step,
      continues: { interrupted: true, feedback, clean: true },
    });
    expect(opening).toContain(`${PUT_ASIDE}\n\nAn earlier run of this step was cut short.`);
    expect(followUp).toMatch(/^You were cut short\. Go on with the step from where you stopped\./);
  });

  it("tells the diagnosis in a part of its own, after what stopped the last attempt", () => {
    const feedback = { kind: "run_failed", why: "The schema file is missing." } as const;
    const { opening } = briefOf({
      ...step,
      diagnosis,
      continues: { interrupted: false, feedback, clean: true },
    });
    expect(opening).toContain(
      [
        PUT_ASIDE,
        "",
        DIAGNOSED,
        "The cause: The step asks for cents and the model keeps dollars.",
        "What shows it: src/model.ts:12 multiplies by 100.",
        "The advice: Keep cents from the first line.",
        "",
        REPORT,
      ].join("\n"),
    );
    expect(briefOf(step).opening).not.toContain("says why");
  });
});

const failing: DiagnoseBriefInput = {
  intent: step.intent,
  step: 1,
  steps: 3,
  title: step.title,
  instructions: step.instructions,
  gates,
  guidance: "Say the cause, and show it.\n",
  feedback: { kind: "run_failed", why: "The schema file is missing." },
  attempts: [],
};

describe("the brief of a diagnosis", () => {
  it("says the step in its place, the last failure and where the failed work is", () => {
    const told = diagnoseBriefOf(failing);
    expect(told).toContain("\n\nStep 2 of 3: Add the search endpoint\nExpose GET /books?author=");
    expect(told).toContain(
      `these checks run on its work, and every one has to pass:\n- tests: \`pnpm test\`\n${NOT_GIVEN}\n\n`,
    );
    expect(told).toContain(
      `\n\nThe last attempt at this step stopped and said: The schema file is missing.\n${HERE}\n\n${RUNS}\n\nSay the cause, and show it.\n\nAnswer with the cause`,
    );
    expect(told).not.toContain("What was tried");
  });

  it("tells a run that stopped once, in the list of what was tried, and not again as the last failure", () => {
    const attempts: FailedAttempt[] = [
      { attempt: 1, by: "fake", stopped: { kind: "gate_failed", gate: "lint", detail: "x" } },
      { attempt: 2, by: "fake", stopped: { kind: "run_failed", why: "The schema file is missing." } },
    ];
    const told = diagnoseBriefOf({ ...failing, attempts });
    expect(told).toContain(
      `- Attempt 2, by fake: it stopped and said: The schema file is missing.\n\n${HERE}\n\n${RUNS}`,
    );
    expect(told.split("The schema file is missing.")).toHaveLength(2);
  });

  it("leaves no gap where it has nothing to say: with no attempt on record, the failure follows the checks", () => {
    const told = diagnoseBriefOf(failing);
    expect(told).toContain(
      `- tests: \`pnpm test\`\n${NOT_GIVEN}\n\nThe last attempt at this step stopped and said:`,
    );
    expect(told).not.toContain("\n\n\n");
  });

  it("says so when the project has no check", () => {
    const told = diagnoseBriefOf({ ...failing, gates: [] });
    expect(told).toContain("\n\nNo automatic check runs on this step.\n\n");
    expect(told).not.toContain("these checks run");
  });

  it("says in one line how each attempt ended: what its run said, where the time of one past its limit went, or which check refused its work", () => {
    const attempts: FailedAttempt[] = [
      { attempt: 1, by: "fake", stopped: { kind: "run_failed", why: "no schema" } },
      { attempt: 2, by: "fake/strong", stopped: { kind: "gate_failed", gate: "lint", detail: "x" } },
      { attempt: 3, by: "fake", stopped: { kind: "out_of_reach", why: "only the merge is left" } },
      { attempt: 4, by: "fake", stopped: { kind: "past_limit", timeWentTo: "commands" } },
    ];
    expect(diagnoseBriefOf({ ...failing, attempts })).toContain(
      [
        "",
        "What was tried:",
        "- Attempt 1, by fake: it stopped and said: no schema",
        "- Attempt 2, by fake/strong: the check lint refused its work",
        "- Attempt 3, by fake: it said that the only work left is outside what a run may change: only the merge is left",
        "- Attempt 4, by fake: it passed its time limit and was stopped, and most of its time went to commands and waiting, not to the work",
        "",
        "The last attempt at this step stopped",
      ].join("\n"),
    );
  });
});

const plan = PlanSchema.parse([
  { title: "Add the model", instructions: "Create the book model." },
  { title: "Add the endpoint", instructions: "Expose the books." },
  { title: "Add the page", instructions: "Show the books." },
]);
const left: ReplanBriefInput = {
  intent: step.intent,
  plan,
  step: 1,
  trunk: "main",
  gates,
  guidance: "Use as few steps as the work has.\n",
  feedback: { kind: "gate_failed", gate: "tests", detail: "expected 2, got 3" },
  runTimes: NO_RUN_IN_THE_LOG,
};

describe("the brief of a new plan of what is left", () => {
  it("says what became of each step, and shows the steps that are planned again as they were asked", () => {
    const told = replanBriefOf(left);
    expect(told).toContain(
      "\n\nThe plan as it was:\n1. Add the model (done and committed)\n2. Add the endpoint (failed)\n3. Add the page (not started)\nThe steps that are done stay as they are, and are not planned again.\n\n",
    );
    expect(told).toContain(
      "\n\nThe step that failed was asked like this:\nAdd the endpoint\nExpose the books.\n\n",
    );
    expect(told).toContain(
      "\n\nThe steps after it, which were asked like this and are planned again too:\n\nAdd the page\nShow the books.\n\nThe check tests refused the work of the last attempt at this step. The end of what it printed:\nexpected 2, got 3\nThe work of the last attempt is in this folder",
    );
    expect(told).toContain("before the first of the new steps starts.\n\nWhen a step is done, these checks");
    expect(told).toContain(
      `- tests: \`pnpm test\`\n\nUse as few steps as the work has.\n\n${toldOfOneRun("30 minutes")}\n\n${DONE_BY_BOROS}\n\nAnswer with the steps`,
    );
    expect(told.endsWith("\nThe stream has room for 19 more steps at most.")).toBe(true);
  });

  it("says that nothing is done when the first step is the one that failed, and names no step after the last", () => {
    const told = replanBriefOf({ ...left, plan: plan.slice(0, 1), step: 0 });
    expect(told).toContain("The plan as it was:\n1. Add the model (failed)\nNone of its steps is done.\n\n");
    expect(told).not.toContain("The steps after it");
    expect(told.endsWith("\nThe stream has room for 20 more steps at most.")).toBe(true);
  });

  it("tells the diagnosis after the failure, and says so when the project has no check", () => {
    const told = replanBriefOf({ ...left, gates: [], diagnosis: { cause: "c", evidence: "e", advice: "a" } });
    expect(told).toContain(
      `new steps starts.\n\n${DIAGNOSED}\nThe cause: c\nWhat shows it: e\nThe advice: a\n\nNo automatic check runs on the steps of this project.\n\nUse as few`,
    );
  });

  it("tells what the checks answered to the tries before the last one, and the last refusal only once", () => {
    const earlier = { gate: "lint", detail: "unused import" };
    const last = { gate: "tests", detail: "expected 2, got 3" };
    const told = replanBriefOf({ ...left, refusals: [earlier, last] });
    expect(told).toContain(
      "\n1. The check lint refused the work. The end of what it printed:\nunused import\n\n",
    );
    expect(told.split("expected 2, got 3")).toHaveLength(2);
  });

  it("shows the step that failed whole up to a size, and each step after it in short", () => {
    const sized = (failed: number, later: number) =>
      replanBriefOf({
        ...left,
        plan: PlanSchema.parse([
          plan[0],
          { title: "Add the endpoint", instructions: "f".repeat(failed) },
          { title: "Add the page", instructions: "l".repeat(later) },
        ]),
      });
    expect(sized(12_000, 600)).toContain(`\nAdd the endpoint\n${"f".repeat(12_000)}\n\n`);
    expect(sized(12_000, 600)).toContain(`\nAdd the page\n${"l".repeat(600)}\n\n`);
    expect(sized(12_001, 601)).toContain(`\nAdd the endpoint\n${"f".repeat(11_994)} [cut]\n\n`);
    expect(sized(12_001, 601)).toContain(`\nAdd the page\n${"l".repeat(594)} [cut]\n\n`);
  });
});
