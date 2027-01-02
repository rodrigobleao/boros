import { InstantSchema } from "@boros/kernel";
import { filled } from "@boros/kernel/testing";
import { describe, expect, it } from "vitest";
import { MAX_INTERVIEW_BRIEF_CHARS } from "../../rounds/interview-brief.ts";
import {
  COMMAND,
  coveredAnswer,
  INTERVIEW,
  interviewToAsk,
  NOTHING_OPEN,
  START_OF_INTERVIEWS,
  uncoveredAnswer,
  WHY_UNCOVERED,
  whatIsOpenIn,
} from "../../testing/asked-interviews.ts";
import { TEST_PROJECT } from "../../testing/fakes.ts";
import { interviewAnswerAtEveryLimit } from "../../testing/interview-briefs.ts";
import { givenInterviewUnit } from "../../testing/interviews.ts";
import {
  CHECK_WITH_EVERY_FIELD,
  interviewAnswerEntry,
  interviewIn,
  interviewNamed,
  keepInterviewEntries,
} from "../../testing/kept-interviews.ts";
import { answerInterview } from "../interview.ts";

const CORRECTED = interviewNamed("orders-again");
const CORRECTION = "  Sell the maps first,\n\tand the books never. ";

const correcting = (command = CORRECTION) =>
  ({ kind: "correction", interview: CORRECTED, command, earlier: INTERVIEW }) as const;

const FIRST_ANSWER_AS_TOLD = `=== 1 ===
asks: feature
understood: The owner wants the orders of a month in a file
said:
- The file is a CSV
behaviour:
b1: With two orders in the month, the file has two lines after its header
decided:
d1 point: Which separator the file has
taken: The file has a comma between two fields
reason: The other export of the project has one
source: code
change: cheap
improvements: none
examined:
- A sheet with colours was looked at, and a plain file is read by every program
market: none
out:
- No order is changed
stages: none
units:
- name: export-orders
why: Orders can be read outside the shop
holds: b1, d1
unsettled:
- what: Whether a refund is an order
why: No file of the project says it
taken: A refund is left out
=== 1 ===`;

describe("a command that corrects an earlier answer", () => {
  it("is asked with that answer whole beside it, and gives a new answer that says what it corrects", async () => {
    const { app, ask, askTo, asked, answerInTurn, clock, kept } = interviewToAsk();
    await ask();
    const before = await kept();
    clock.advance(5_000);
    answerInTurn(coveredAnswer({ understood: "The owner wants maps" }));
    const outcome = await askTo(correcting());
    if (outcome.kind !== "answered") throw new Error(JSON.stringify(outcome));

    const [, request, ...others] = asked();
    expect(others).toEqual([]);
    expect(request).toMatchObject({
      run: { stream: "shop", id: "interview-orders-again-1" },
      purpose: "interview",
      attempt: 1,
      instructions: CORRECTION,
      access: "read",
    });
    expect(request).not.toHaveProperty("session");
    const opening = request?.brief.opening ?? "";
    expect(opening).toContain("=== 1 ===\n  Sell the maps first,\n and the books never. \n=== 1 ===\n\n");
    expect(opening).toContain("the command above corrects it.");
    expect(opening).toContain(FIRST_ANSWER_AS_TOLD);
    expect(opening).not.toContain(COMMAND);

    const { answer } = outcome;
    expect(answer).toMatchObject({
      interview: CORRECTED,
      keptAt: InstantSchema.parse(START_OF_INTERVIEWS + 5_000),
      commandAsTyped: CORRECTION,
      commitRead: app.world.trunk,
      goesOnFrom: { kind: "correction", answer: INTERVIEW },
      checked: { answer: { understood: "The owner wants maps" } },
    });
    expect(answer.shown).toContain("  corrects the answer: orders\n  id: orders-again\n");
    expect(answer.shown).toContain("  consumed: 1100 tokens, $0.01, in 1 run\n");
    expect(await interviewIn(app.store, CORRECTED)).toMatchObject({
      kind: "readable",
      answer,
      runs: [{ run: "interview-orders-again-1" }],
    });
    expect(await kept()).toEqual(before);
    expect(await whatIsOpenIn(app)).toEqual(NOTHING_OPEN);
  });

  it("has a refused answer told back once, with the earlier answer handed over again", async () => {
    const { app, ask, askTo, asked, answerInTurn } = interviewToAsk();
    await ask();
    answerInTurn(uncoveredAnswer(), uncoveredAnswer());
    expect(await askTo(correcting())).toEqual({ kind: "unanswered", why: WHY_UNCOVERED });
    const [, , second, ...others] = asked();
    expect(others).toEqual([]);
    expect(second).toMatchObject({
      run: { id: "interview-orders-again-2" },
      session: "session-of-interview-orders-again-1",
    });
    expect(second?.brief.opening).toContain(FIRST_ANSWER_AS_TOLD);
    expect(second?.brief.followUp).toContain(WHY_UNCOVERED);
    expect(await interviewIn(app.store, CORRECTED)).toMatchObject({ kind: "unanswered" });
  });

  it("may correct a correction, and names the answer that it was given and no older one", async () => {
    const { ask, askTo, asked, answerInTurn } = interviewToAsk();
    await ask();
    answerInTurn(
      coveredAnswer({ units: [{ ...givenInterviewUnit({ holds: ["b1", "d1"] }), name: "maps" }] }),
    );
    await askTo(correcting());
    const third = { ...correcting("Sell globes."), interview: interviewNamed("third"), earlier: CORRECTED };
    expect(await askTo(third)).toMatchObject({
      kind: "answered",
      answer: { commandAsTyped: "Sell globes.", goesOnFrom: { kind: "correction", answer: CORRECTED } },
    });
    expect(asked()[2]?.brief.opening).toContain("- name: maps\n");
    expect(asked()[2]?.brief.opening).not.toContain("- name: export-orders\n");
  });

  it("gives the answer that is kept under its own id when it is asked again, and starts nothing", async () => {
    const { ask, askTo, asked, trunkReads } = interviewToAsk();
    await ask();
    const first = await askTo(correcting());
    expect(await askTo({ ...correcting("Sell globes."), earlier: interviewNamed("nowhere") })).toEqual(first);
    expect(asked()).toHaveLength(2);
    expect(trunkReads()).toBe(2);
  });

  it.each([
    ["too long", "x".repeat(40_001), "The command has 40001 characters, and the most is 40000."],
    ["blank", " ", "The command has 1 character and says nothing that can be read, and the most is 40000."],
  ])("is refused when it is %s, as a first command is", async (_, command, why) => {
    const { app, askTo, asked, trunkReads } = interviewToAsk();
    await keepInterviewEntries(app.store, interviewAnswerEntry());
    expect(await askTo(correcting(command))).toEqual({
      kind: "unanswered",
      why: expect.stringContaining(why),
    });
    expect(asked()).toEqual([]);
    expect(trunkReads()).toBe(0);
  });
});

describe("the largest earlier answer together with the longest command", () => {
  const LONGEST_COMMAND = filled("Sell maps. ", 40_000);
  const TEXT_OF_STEP = filled("Settle first what is wanted. ", 2_900);
  const LINES_OF_LARGEST_ANSWER = 186;

  it.each([
    { kind: "correction", interview: CORRECTED, command: LONGEST_COMMAND, earlier: INTERVIEW },
    { kind: "next_stage", interview: CORRECTED, earlier: INTERVIEW },
  ] as const)("go whole to both runs of a $kind", async (toAnswer) => {
    const { app, asked, answerInTurn } = interviewToAsk();
    const answer = interviewAnswerAtEveryLimit();
    const checked = { ...CHECK_WITH_EVERY_FIELD, answer };
    const commandAsTyped = toAnswer.kind === "next_stage" ? LONGEST_COMMAND : "Sell books.";
    await keepInterviewEntries(app.store, interviewAnswerEntry({ checked, commandAsTyped }));
    app.world.memory.repository.land("AGENTS.md", "Every rule has a check.\n".repeat(20_000));
    answerInTurn(uncoveredAnswer(), coveredAnswer());
    const told = { ...app, skills: { ...app.skills, interview: TEXT_OF_STEP } };
    expect(await answerInterview(told, TEST_PROJECT, toAnswer)).toMatchObject({
      kind: "answered",
      answer: { commandAsTyped: LONGEST_COMMAND },
    });
    expect(asked()).toHaveLength(2);
    for (const { brief } of asked()) {
      expect(brief.opening).toHaveLength(MAX_INTERVIEW_BRIEF_CHARS);
      expect(brief.opening).toContain(`\n${LONGEST_COMMAND}\n`);
      expect(brief.opening.split(answer.understood.slice(0, 100)).length - 1).toBe(LINES_OF_LARGEST_ANSWER);
    }
  });
});
