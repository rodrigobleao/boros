import { describe, expect, it } from "vitest";
import { ROUNDS_TITLE_TOLD_TO_ANALYST, WORK_IN_FOLDER_TOLD_TO_ANALYST } from "../../testing/analyst-told.ts";
import {
  FRAME_TOLD_AT_LADDER_END,
  HOW_TO_GO_ON_TOLD_AT_LADDER_END,
  HOW_TO_REPLAN_OR_STOP_TOLD_AT_LADDER_END,
  NOTHING_MOVED_TOLD_AT_LADDER_END,
} from "../../testing/ladder-end-told.ts";
import {
  type LadderEndBriefInput,
  MAX_REFUSAL_THAT_MOVED_CHARS,
  writeLadderEndBrief,
} from "../ladder-end-brief.ts";

type Failure = LadderEndBriefInput["feedback"];
type Work = LadderEndBriefInput["work"];

const refusal = { gate: "tests", detail: "src/books.ts:12 expected 2, got 3" };
const NOTHING = { steps: [], findings: [], checks: [], refusals: [] };
const MOVED: LadderEndBriefInput["moved"] = {
  steps: [{ step: 0, title: "Add the model" }],
  findings: [{ path: "src/page.ts", problem: "The page shows one book." }],
  checks: ["types"],
  refusals: [
    { kind: "gate", gate: "tests", step: 1, lines: ["src/books.ts:12", "src/books.ts:40"] },
    { kind: "clash", step: 1, lines: ["src/shop.ts"] },
    { kind: "gate", gate: "lint", step: 1, lines: [] },
  ],
};
const MOVED_TOLD = [
  "What moved since the last answer of an analyst that was taken, or since the work was planned when there was none:",
  "Steps that were done and committed:",
  "- Step 1: Add the model",
  "Findings of a review that a later review closed:",
  "- src/page.ts: The page shows one book.",
  "Checks that refused the work and pass now:",
  "- types",
  "Refusals of other lines than every earlier one of their step:",
  "- The check tests, at step 2: src/books.ts:12, src/books.ts:40",
  "- A clash with the trunk, at step 2: src/shop.ts",
  "- The check lint, at step 2: it named no line",
].join("\n");

const work: Work = {
  plan: [
    { title: "Add the model", instructions: "Create the book model." },
    { title: "Add the search endpoint", instructions: "Expose GET /books?author= with a test." },
    { title: "Add the page", instructions: "Show the books." },
  ],
  isStepStarted: true,
  isWorkInFolder: true,
  repairedFor: undefined,
  refusal,
  rounds: [{ title: "A run of step 1", lines: ["It ended.", "Every check passed."] }],
};

const asked: LadderEndBriefInput = {
  intent: "Let readers search the catalogue by author.",
  step: 1,
  feedback: { kind: "gate_failed", ...refusal },
  moved: MOVED,
  goOn: "may_be_answered",
  work,
};

const UP_TO_THE_ROUNDS = [
  FRAME_TOLD_AT_LADDER_END,
  "The goal of the whole work:\nLet readers search the catalogue by author.",
  "The plan, with what each step asks:",
  "1. Add the model (done and committed)\nCreate the book model.",
  "2. Add the search endpoint (under way)\nExpose GET /books?author= with a test.",
  "3. Add the page (not started)\nShow the books.",
  ROUNDS_TITLE_TOLD_TO_ANALYST,
  "1. A run of step 1\nIt ended.\nEvery check passed.",
];
const STEPS_LEFT = "The work is at step 2 of 3. What is left: steps 2 to 3 of the plan.";
const STANDS = "What stands against the work now is the failure of its last try.";
const REFUSED_TOLD = `${STANDS} The check tests refused the work of the last attempt at this step. The end of what it printed:\nsrc/books.ts:12 expected 2, got 3`;
const MAY_ANSWER_ALL = [...HOW_TO_GO_ON_TOLD_AT_LADDER_END, ...HOW_TO_REPLAN_OR_STOP_TOLD_AT_LADDER_END];
const MAY_NOT_GO_ON = ["Answer `replan` or `stop`.", ...HOW_TO_REPLAN_OR_STOP_TOLD_AT_LADDER_END];

describe("what an analyst is told of a step that used every try", () => {
  it("is the goal, the plan, the rounds, what is left, the failure, what moved by name and the three answers, and nothing of a forecast", () => {
    const brief = writeLadderEndBrief(asked);
    expect(brief).toBe(
      [
        ...UP_TO_THE_ROUNDS,
        STEPS_LEFT,
        REFUSED_TOLD,
        WORK_IN_FOLDER_TOLD_TO_ANALYST,
        MOVED_TOLD,
        ...MAY_ANSWER_ALL,
      ].join("\n\n"),
    );
    expect(brief).not.toMatch(/forecast|spent/);
  });

  it("is that nothing moved, and that this is why it may not go on", () => {
    const brief = writeLadderEndBrief({ ...asked, moved: NOTHING, goOn: "nothing_moved" });
    expect(brief).toBe(
      [
        ...UP_TO_THE_ROUNDS,
        STEPS_LEFT,
        REFUSED_TOLD,
        WORK_IN_FOLDER_TOLD_TO_ANALYST,
        NOTHING_MOVED_TOLD_AT_LADDER_END,
        "You may not answer `go_on`, because nothing moved.",
        ...MAY_NOT_GO_ON,
      ].join("\n\n"),
    );
  });

  it("is what moved, and that the last go on was for this same refusal when that is why it may not go on", () => {
    expect(writeLadderEndBrief({ ...asked, goOn: "let_go_on_already" })).toBe(
      [
        ...UP_TO_THE_ROUNDS,
        STEPS_LEFT,
        REFUSED_TOLD,
        WORK_IN_FOLDER_TOLD_TO_ANALYST,
        MOVED_TOLD,
        "You may not answer `go_on`, because the last answer to this question was to go on, after this same refusal of the same lines.",
        ...MAY_NOT_GO_ON,
      ].join("\n\n"),
    );
  });

  it.each([
    ["may_be_answered", MOVED, MOVED_TOLD, "Answer `go_on`"],
    ["nothing_moved", NOTHING, NOTHING_MOVED_TOLD_AT_LADDER_END, "You may not answer `go_on`"],
  ] as const)(
    "is also why its last answer was refused, when it was, before the answers: %s",
    (goOn, moved, movedTold, next) => {
      const refused = "The analyst ended without the answer that was asked.";
      expect(writeLadderEndBrief({ ...asked, goOn, moved, refused })).toContain(
        `\n\n${movedTold}\n\nYou were asked before, and gave no answer that could be used: ${refused}\n\n${next}`,
      );
    },
  );

  it("says of which kind nothing moved, when something of another did", () => {
    const refusals = MOVED.refusals.slice(1, 2);
    expect(writeLadderEndBrief({ ...asked, moved: { ...NOTHING, refusals } })).toContain(
      "\nSteps that were done and committed: none.\nFindings of a review that a later review closed: none.\nChecks that refused the work and pass now: none.\nRefusals of other lines than every earlier one of their step:\n- A clash with the trunk, at step 2: src/shop.ts\n\n",
    );
    expect(writeLadderEndBrief({ ...asked, moved: { ...NOTHING, checks: ["types"] } })).toContain(
      "\n- types\nRefusals of other lines than every earlier one of their step: none.\n\n",
    );
  });

  it("holds the latest twenty of the refusals, each on one line and cut where it is long", () => {
    const refusalOf = (line: string) => ({ kind: "clash", step: 0, lines: [line] }) as const;
    const refusals = Array.from({ length: 22 }, (_, place) => refusalOf(`src/${place + 1}.ts`));
    const brief = writeLadderEndBrief({ ...asked, moved: { ...NOTHING, refusals } });
    expect(brief).toContain("of their step:\n- A clash with the trunk, at step 1: src/3.ts\n");
    expect(brief).toContain("at step 1: src/22.ts\n2 older than these are not shown.\n\n");

    const told = "A clash with the trunk, at step 1: ";
    const lineOf = (chars: number) => {
      const line = "x".repeat(chars - told.length);
      const text = writeLadderEndBrief({ ...asked, moved: { ...NOTHING, refusals: [refusalOf(line)] } });
      return text.split("\n").find((each) => each.startsWith(`- ${told}`));
    };
    expect(lineOf(MAX_REFUSAL_THAT_MOVED_CHARS)).toHaveLength(602);
    expect(lineOf(MAX_REFUSAL_THAT_MOVED_CHARS)).not.toContain("[cut]");
    expect(lineOf(MAX_REFUSAL_THAT_MOVED_CHARS + 1)).toHaveLength(602);
    expect(lineOf(MAX_REFUSAL_THAT_MOVED_CHARS + 1)?.endsWith("x [cut]")).toBe(true);
    const broken = [refusalOf("src/a\nb.ts")];
    expect(writeLadderEndBrief({ ...asked, moved: { ...NOTHING, refusals: broken } })).toContain(
      ": src/a b.ts\n",
    );
  });
});

const ALSO_STANDS =
  "The last refusal of a check still stands too. The check tests refused the work. The end of what it printed:\nsrc/books.ts:12 expected 2, got 3";
const REPAIR = "Every step is done and committed. What is left is the repair of the committed change.";
const REFUSED_WHOLE =
  "Every step of this request was done and committed. Then the checks at the project's remote judged the whole change, and the check lint refused it. The end of what the check printed:\nsrc/a.ts:1 unused";
const CLASHED =
  "The work of this step was done, and then the trunk took other work that changed the same lines.";
const clash = (count: number, ...paths: string[]): Failure => ({
  kind: "conflict",
  clashing: { count, paths },
});
const changeRefused = { kind: "change_refused", gate: "lint", detail: "src/a.ts:1 unused" } as const;
const reviewed = {
  kind: "review_rejected",
  findings: [{ path: "src/a.ts", line: 3, problem: "The price is lost.", evidence: "Line 3 drops it." }],
} as const;
const committed = { isWorkInFolder: false, refusal: undefined };

const FAILURES: readonly (readonly [string, Failure, Partial<Work>, string[]])[] = [
  [
    "a run that gave up",
    { kind: "run_failed", why: "It does not build." },
    { refusal: undefined },
    [
      STEPS_LEFT,
      `${STANDS} The last attempt at this step stopped and said: It does not build.`,
      WORK_IN_FOLDER_TOLD_TO_ANALYST,
    ],
  ],
  [
    "a run that gave up after a check refused the one before",
    { kind: "run_failed", why: "It does not build." },
    {},
    [
      STEPS_LEFT,
      `${STANDS} The last attempt at this step stopped and said: It does not build.`,
      ALSO_STANDS,
      WORK_IN_FOLDER_TOLD_TO_ANALYST,
    ],
  ],
  [
    "a run that passed its time limit",
    { kind: "past_limit", why: "It passed 60 minutes.", timeWentTo: "model" },
    { refusal: undefined },
    [
      STEPS_LEFT,
      `${STANDS} The last attempt at this step passed its time limit and was stopped, and most of its time went to the model, not to commands and waiting. Its runtime said: It passed 60 minutes.`,
      WORK_IN_FOLDER_TOLD_TO_ANALYST,
    ],
  ],
  [
    "a check that refused the step",
    { kind: "gate_failed", ...refusal },
    {},
    [STEPS_LEFT, REFUSED_TOLD, WORK_IN_FOLDER_TOLD_TO_ANALYST],
  ],
  [
    "a check that refused the repair of a change that a review sent back",
    { kind: "gate_failed", ...refusal },
    { repairedFor: { ...reviewed, findings: [...reviewed.findings] } },
    [
      `${REPAIR} It is repaired because a review of the whole change found these problems, which are still open:\n1. src/a.ts:3: The price is lost.\n   What shows it: Line 3 drops it.`,
      REFUSED_TOLD,
      WORK_IN_FOLDER_TOLD_TO_ANALYST,
    ],
  ],
  [
    "a check that refused the whole change",
    changeRefused,
    { ...committed, repairedFor: changeRefused },
    [REPAIR, `${STANDS} ${REFUSED_WHOLE}`],
  ],
  [
    "a clash with the trunk whose files are known",
    clash(3, "src/shop.ts", "src/a\nb.ts"),
    { ...committed, repairedFor: { kind: "conflict" } },
    [
      REPAIR,
      `${STANDS} ${CLASHED}\nThe two clash in 3 files:\n- src/shop.ts\n- src/a b.ts\n1 more are not shown.`,
    ],
  ],
  [
    "a clash with the trunk in one file",
    clash(1, "src/shop.ts"),
    { ...committed, repairedFor: { kind: "conflict" } },
    [REPAIR, `${STANDS} ${CLASHED}\nThe two clash in 1 file:\n- src/shop.ts`],
  ],
  [
    "a clash with the trunk whose files are not known",
    { kind: "conflict" },
    { ...committed, repairedFor: { kind: "conflict" } },
    [REPAIR, `${STANDS} ${CLASHED}`],
  ],
];

describe("what stands against the work, as an analyst is told it at the end of the ladder", () => {
  it.each(FAILURES)("is told whole once, with what is left, after %s", (_what, feedback, changed, told) => {
    const input = { ...asked, feedback, work: { ...work, ...changed } };
    const lastRound = UP_TO_THE_ROUNDS.at(-1);
    const withMovement = [lastRound, ...told, MOVED_TOLD, "Answer `go_on`"].join("\n\n");
    expect(writeLadderEndBrief(input)).toContain(withMovement);
    const without = writeLadderEndBrief({ ...input, moved: NOTHING, goOn: "nothing_moved" });
    const withoutMovement = [lastRound, ...told, NOTHING_MOVED_TOLD_AT_LADDER_END, "You may not answer"];
    expect(without).toContain(withoutMovement.join("\n\n"));
  });
});
