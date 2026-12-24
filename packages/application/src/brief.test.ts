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

describe("the brief of a run", () => {
  it("says the goal, the step, the checks, how to work and what to answer, and nothing else", async () => {
    expect(briefOf(step)).toEqual({
      opening: [
        "You are carrying out one step of a larger piece of work in this repository.",
        "The goal of the whole work:\nLet readers search the catalogue by author.",
        "Step 1 of 1: Add the search endpoint\nExpose GET /books?author= and cover it with a test.",
        'After your run ends, these checks are run on your work, in this order, and every one has to pass:\n- tests: `pnpm test --filter "my app"`',
        "Leave your changes uncommitted.",
        "End with your report: whether the step is done or you are blocked, and one or two sentences about what you did or what stops you.",
      ].join("\n\n"),
    });
  });

  it("says so when the project has no check", async () => {
    const { opening } = briefOf({ ...step, gates: [] });
    expect(opening).toContain("No automatic check runs on this step");
    expect(opening).not.toContain("these checks are run");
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

  it("stays small: the frame around the step is a few hundred characters", async () => {
    const frame = briefOf({ ...step, intent: "", title: "", instructions: "", guidance: "" }).opening;
    expect(frame.length).toBeLessThan(700);
  });

  it("tells a new agent what the refused run left, and the agent that did it only what came back", async () => {
    const feedback = { kind: "gate_failed", gate: "tests", detail: "expected 2, got 3" } as const;
    const { opening, followUp } = briefOf({ ...step, continues: { interrupted: false, feedback } });
    expect(opening).toContain(
      "the check tests refused it. The end of what the check printed:\nexpected 2, got 3",
    );
    expect(opening).toContain("Start from the work that is here");
    expect(followUp).toMatch(
      /^The check tests refused your work\. The end of what it printed:\nexpected 2, got 3\n/,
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
      `The work of this request was done, checked and read, and then the trunk took other work that changed the same lines.\n${settle}\n`,
    );
    expect(
      followUp?.startsWith(`The trunk took other work that changed the same lines as yours.\n${settle}\n\n`),
    ).toBe(true);
    expect(followUp).toContain("End with your report");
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

  it("gives a new agent both facts when a refused run was repeated and cut short", async () => {
    const feedback = { kind: "gate_failed", gate: "lint", detail: "unused import" } as const;
    const { opening, followUp } = briefOf({ ...step, continues: { interrupted: true, feedback } });
    expect(opening).toContain("the check lint refused it");
    expect(opening).toContain("was cut short");
    expect(followUp).not.toContain("lint");
  });
});
