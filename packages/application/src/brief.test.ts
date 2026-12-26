import type { Feedback } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type BriefInput, briefOf } from "./brief.ts";
import { GateSpecSchema } from "./project.ts";

const step: BriefInput = {
  intent: "Let readers search the catalogue by author.",
  step: 0,
  steps: 1,
  title: "Add the search endpoint",
  instructions: "Expose GET /books?author= and cover it with a test.",
  gates: [GateSpecSchema.parse({ name: "tests", command: ["pnpm", "test", "--filter", "my app"] })],
  guidance: "Leave your changes uncommitted.\n",
};

const owedFinding = {
  path: "src/model.ts",
  line: 12,
  problem: "The price is rounded before the discount is applied.",
  evidence: "priceOf(10.05, 0.5) gives 5.03 and the test expects 5.02.",
};

const OWED_TOLD = [
  "The earlier run was answering a review of the work in this folder, which found these problems:",
  "1. src/model.ts:12: The price is rounded before the discount is applied.",
  "   What shows it: priceOf(10.05, 0.5) gives 5.03 and the test expects 5.02.",
  "That run may have answered some of them and not others, so check each one against what is here.",
  "Fix each one, in every place where the same mistake appears and not only where it was shown, or say in your report why it is not a problem.",
].join("\n");

describe("the brief of a run", () => {
  it("says the goal, the step, the checks, how to work and what to answer, and nothing else", async () => {
    expect(briefOf(step)).toEqual({
      opening: [
        "You are carrying out one step of a larger piece of work in this repository.",
        "The goal of the whole work:\nLet readers search the catalogue by author.",
        "Step 1 of 1: Add the search endpoint\nExpose GET /books?author= and cover it with a test.",
        `After your run ends, these checks are run on your work, in this order, and every one has to pass:\n- tests: \`pnpm test --filter "my app"\`\nA check that needs what this run is not given, such as a port, the list of processes or a place to write, fails here for that reason and not for the step's.`,
        "boros writes the commit message of each step from its title, and ends it with a line for each `Refs #<n>` that the request asks for, and none that closes an issue.",
        "Leave your changes uncommitted.",
        "End with your report: whether the step is done, you are blocked because the work itself cannot be done, what is left is out of your reach, or what stops you is a fault outside this folder that no change in it can mend; what you did or what stops you; each check you could not run here; each thing the step asks that you did not do; the reading you took where the step left a choice; and what you saw outside the step and left alone.",
      ].join("\n\n"),
    });
  });

  it("says so when the project has no check", async () => {
    const { opening } = briefOf({ ...step, gates: [] });
    expect(opening).toContain("No automatic check runs on this step");
    expect(opening).toContain("boros writes the commit message of each step from its title");
    expect(opening).not.toContain("these checks are run");
  });

  it.each([
    [["mutation", "static"], "\nOne refusal by any of these sends the work back: `mutation`, `static`."],
    [[], ""],
  ])("says that the remote judges the work next, with %j as certain", async (certain, named) => {
    const told = `Once your work passes every check of this machine, it is pushed for you, and the checks at the project's remote judge it there.${named}\nThe project's own instructions tell which of those checks to try in this folder and which to leave to the remote: what the remote refuses comes back to you.`;
    expect(briefOf({ ...step, remoteChecks: { certain } }).opening).toContain(
      `step's.\n\n${told}\n\nboros writes`,
    );
    expect(briefOf({ ...step, gates: [], remoteChecks: { certain } }).opening).toContain(`test.\n\n${told}`);
  });

  it("says how the folder was made ready, when the project has commands for that", async () => {
    const setup = [
      GateSpecSchema.parse({ name: "install", command: ["pnpm", "install", "--frozen-lockfile"] }),
    ];
    expect(briefOf({ ...step, setup }).opening).toContain(
      "they run again before the checks:\n- install: `pnpm install --frozen-lockfile`\n\nLeave your changes",
    );
    expect(briefOf(step).opening).not.toContain("made ready");
  });

  it("tells a new agent what the refused run left, and the agent that did it only what came back", async () => {
    const feedback = { kind: "gate_failed", gate: "tests", detail: "expected 2, got 3" } as const;
    const { opening, followUp } = briefOf({ ...step, continues: { interrupted: false, feedback } });
    expect(opening).toContain(
      "the check tests refused it. The end of what the check printed:\nexpected 2, got 3",
    );
    expect(opening).toContain("Start from the work that is here");
    expect(followUp).toMatch(
      /^The check tests refused your work\. The end of what it printed:\nexpected 2, got 3\nFix it, and run again what of the check can run here\.\n/,
    );
    expect(followUp).not.toContain("The goal of the whole work");
    expect(followUp).toContain("End with your report");
  });

  it("tells an agent, word for word, what to do with work that the trunk refused for the same lines", async () => {
    const settle = [
      "The work is in this folder, put on top of the trunk as it is now. Where both changed the same lines, the file holds both versions, between lines that start with <<<<<<<, ======= and >>>>>>>.",
      "Make each of those files right: keep what the trunk did and what this request asks for, and leave none of those lines behind. Then make the checks pass.",
    ].join("\n");
    const feedback = { kind: "conflict" } as const;
    const { opening, followUp } = briefOf({ ...step, continues: { interrupted: false, feedback } });

    expect(opening).toContain(
      `The work of this request was done, checked and read, and then the trunk took other work that changed the same lines.\n${settle}\n\nEnd with your report`,
    );
    expect(
      followUp?.startsWith(`The trunk took other work that changed the same lines as yours.\n${settle}\n\n`),
    ).toBe(true);
    expect(followUp).toContain("End with your report");
    // A project that names no file that a program makes is told nothing of them.
    expect(briefOf({ ...step, generated: [], continues: { interrupted: false, feedback } })).toEqual({
      opening,
      followUp,
    });
  });

  it("tells an agent of a clash which files a program makes were taken from the trunk, and how to make them again", async () => {
    const setup = [GateSpecSchema.parse({ name: "install", command: ["pnpm", "install", "--offline"] })];
    const generated = ["pnpm-lock.yaml", "web/package-lock.json"];
    const feedback = { kind: "conflict" } as const;
    const { opening, followUp } = briefOf({
      ...step,
      setup,
      generated,
      continues: { interrupted: false, feedback },
    });
    const made = [
      "These files are made by a program: `pnpm-lock.yaml`, `web/package-lock.json`. Where this work and the trunk both changed one of them, it was taken as the trunk has it, with no marks to settle.",
      "It is made again by running the command that makes it, one of these:",
      "- install: `pnpm install --offline`",
      "Run that command if your step changed the dependencies.",
    ].join("\n");

    // After what to do with the marks, both for a fresh agent and for the one that goes on.
    expect(opening).toContain(`Then make the checks pass.\n${made}\n\nEnd with your report`);
    expect(followUp).toContain(`Then make the checks pass.\n${made}\n\nEnd with your report`);
    expect(followUp?.startsWith("The trunk took other work that changed the same lines as yours.")).toBe(
      true,
    );
  });

  it("tells an agent of a clash to make the files again when the project has no setup to name", async () => {
    const feedback = { kind: "conflict" } as const;
    const { followUp } = briefOf({
      ...step,
      generated: ["pnpm-lock.yaml"],
      continues: { interrupted: false, feedback },
    });
    expect(followUp).toContain(
      "with no marks to settle.\nIt is made again by running the command that makes it.\nRun that command if your step changed the dependencies.\n\nEnd with your report",
    );
  });

  it("tells nothing of the files a program makes when the feedback is not a clash", async () => {
    const generated = ["pnpm-lock.yaml"];
    const feedbacks = [
      { kind: "run_failed", why: "The schema file is missing." },
      { kind: "gate_failed", gate: "tests", detail: "expected 2, got 3" },
      { kind: "review_rejected", findings: [] },
      { kind: "broken_after_rebase", gate: "tests", detail: "search.test.ts: 1 failed" },
    ] satisfies Feedback[];
    for (const feedback of feedbacks) {
      const continues = { interrupted: false, feedback };
      expect(briefOf({ ...step, generated, continues })).toEqual(briefOf({ ...step, continues }));
      expect(briefOf({ ...step, generated, continues }).opening).not.toContain("pnpm-lock.yaml");
    }
  });

  it("tells an agent, word for word, that the trunk moved under the work and which check refused it on top", async () => {
    const feedback = {
      kind: "broken_after_rebase",
      gate: "tests",
      detail: "search.test.ts: 1 failed",
    } as const;
    const moved = (whose: string) =>
      `${whose} of this request was done, checked and read. Then the trunk took other work and moved under it, and ${whose.toLowerCase()} was put on top of the trunk as it is now, with no clash of lines. There the check tests refused it. The end of what the check printed:\nsearch.test.ts: 1 failed\nIt is in this folder, on top of the trunk. Make the work pass the checks on top of the trunk as it is now, and keep what the trunk did.`;
    const { opening, followUp } = briefOf({
      ...step,
      continues: { interrupted: false, feedback, session: "s-1" },
    });

    // An agent that does not pick the session up reads it in the opening, after how to work.
    expect(opening).toContain(
      `Leave your changes uncommitted.\n\n${moved("The work")}\n\nEnd with your report`,
    );
    // The same hands, in their session, are told it as their own work.
    expect(followUp?.startsWith(`${moved("Your work")}\n\nEnd with your report`)).toBe(true);
    expect(followUp).not.toContain("The goal of the whole work");
  });

  it("passes on what a run that gave up said", async () => {
    const feedback = { kind: "run_failed", why: "The schema file is missing." } as const;
    const { opening, followUp } = briefOf({ ...step, continues: { interrupted: false, feedback } });
    expect(opening).toContain("An earlier run of this step stopped and said: The schema file is missing.");
    expect(followUp).toContain("Your last run stopped and said: The schema file is missing.");
  });

  it("tells a run that follows one cut short to look at what is there, and its own agent just to go on", async () => {
    const { opening, followUp } = briefOf({ ...step, continues: { interrupted: true } });
    expect(opening).toContain(
      "Leave your changes uncommitted.\n\nAn earlier run of this step was cut short.",
    );
    expect(followUp).toMatch(/^You were cut short\. Go on with the step from where you stopped\./);
  });

  it("has nothing to tell the agent that goes on when its last run was neither refused nor cut short", async () => {
    const brief = briefOf({ ...step, continues: { interrupted: false }, generated: ["pnpm-lock.yaml"] });
    expect(brief).toEqual(briefOf(step));
  });

  it("gives a new agent both facts when a refused run was repeated and cut short", async () => {
    const feedback = { kind: "gate_failed", gate: "lint", detail: "unused import" } as const;
    const { opening, followUp } = briefOf({ ...step, continues: { interrupted: true, feedback } });
    expect(opening).toContain("the check lint refused it");
    expect(opening).toContain("was cut short");
    expect(followUp).not.toContain("lint");
  });

  it.each([
    [
      "a run that gave up",
      { kind: "run_failed", why: "The time ran out." },
      "An earlier run of this step stopped and said: The time ran out.",
      "Your last run stopped and said: The time ran out.",
    ],
    [
      "work that a gate refused",
      { kind: "gate_failed", gate: "lint", detail: "unused import" },
      "the check lint refused it. The end of what the check printed:\nunused import",
      "The check lint refused your work. The end of what it printed:\nunused import",
    ],
  ] satisfies [string, Feedback, string, string][])(
    "tells, after %s, the review that the earlier run was answering, in both texts",
    async (_after, feedback, here, yours) => {
      const continues = { interrupted: false, feedback, session: "s-1" };
      const { opening, followUp } = briefOf({ ...step, continues, owed: [owedFinding] });
      expect(opening).toContain(here);
      expect(opening).toContain(`\n\n${OWED_TOLD}\n\nEnd with your report`);
      expect(followUp).toContain(yours);
      expect(followUp).toContain(`\n\n${OWED_TOLD}\n\nEnd with your report`);
      expect(opening.split("Fix each one")).toHaveLength(2);
      expect(followUp?.split("Fix each one")).toHaveLength(2);
    },
  );

  it("tells the review a run was answering also when that run was cut short, and its own agent just to go on", async () => {
    const feedback = { kind: "run_failed", why: "The time ran out." } as const;
    const continues = { interrupted: true, feedback };
    const { opening, followUp } = briefOf({ ...step, continues, owed: [owedFinding] });
    expect(opening).toContain(`${OWED_TOLD}\n\nAn earlier run of this step was cut short.`);
    expect(followUp).toBe(briefOf({ ...step, continues }).followUp);
  });

  it("tells the review a run was answering when that run was cut short before any feedback", async () => {
    const { opening } = briefOf({ ...step, continues: { interrupted: true }, owed: [owedFinding] });
    expect(opening).toContain(
      `Leave your changes uncommitted.\n\n${OWED_TOLD}\n\nAn earlier run of this step was cut short.`,
    );
    expect(briefOf({ ...step, owed: [owedFinding] })).toEqual(briefOf(step));
  });

  it("tells the findings once when the feedback is the review itself, word for word as without them", async () => {
    const feedback: Feedback = { kind: "review_rejected", findings: [owedFinding] };
    const continues = { interrupted: false, feedback };
    const brief = briefOf({ ...step, continues, owed: [owedFinding] });
    expect(brief).toEqual(briefOf({ ...step, continues }));
    expect(brief.opening.split("The price is rounded")).toHaveLength(2);
    expect(brief.opening).not.toContain("was answering a review");
  });

  it("tells every finding of a review, word for word, to a new agent and to the one that did the work", async () => {
    const second = { path: "src/cart.ts", problem: "The cart is empty.", evidence: "cart.test.ts fails." };
    const feedback: Feedback = { kind: "review_rejected", findings: [owedFinding, second] };
    const { opening, followUp } = briefOf({ ...step, continues: { interrupted: false, feedback } });
    const found = [
      "1. src/model.ts:12: The price is rounded before the discount is applied.",
      "   What shows it: priceOf(10.05, 0.5) gives 5.03 and the test expects 5.02.",
      "2. src/cart.ts: The cart is empty.",
      "   What shows it: cart.test.ts fails.",
      "Fix each one, in every place where the same mistake appears and not only where it was shown, or say in your report why it is not a problem.",
    ].join("\n");
    expect(opening).toContain(
      `\n\nThe work of this step is in this folder and passes the checks. A review of it found these problems:\n${found}\n\nEnd with your report`,
    );
    expect(
      followUp?.startsWith(`A review of your work found these problems:\n${found}\n\nEnd with your report`),
    ).toBe(true);
  });

  it("names a finding that has no line by its file alone", async () => {
    const feedback: Feedback = { kind: "review_rejected", findings: [{ ...owedFinding, line: undefined }] };
    const { followUp } = briefOf({ ...step, continues: { interrupted: false, feedback } });
    expect(followUp).toContain("\n1. src/model.ts: The price is rounded before the discount is applied.\n");
  });

  it("changes nothing when no findings are owed", async () => {
    const feedbacks = [
      { kind: "run_failed", why: "The time ran out." },
      { kind: "gate_failed", gate: "tests", detail: "expected 2, got 3" },
    ] satisfies Feedback[];
    for (const feedback of feedbacks) {
      const continues = { interrupted: false, feedback };
      expect(briefOf({ ...step, continues, owed: [] })).toEqual(briefOf({ ...step, continues }));
    }
  });
});
