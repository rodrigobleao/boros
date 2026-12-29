import { type IssueFound, IssuesFoundSchema } from "@boros/application";
import { worthDoing } from "@boros/application/testing";
import { MAX_SUMMARY_CHARS, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  ANSWERS_ABOUT_ISSUES as ANSWERS,
  issueFound,
  LAST_LINE_ABOUT_ISSUES as LAST_LINE,
} from "../../testing/issue-found.ts";
import { listLinesOfIssuesFound } from "../issues-found.ts";

const CONSUMED = "the readings of the last 7 days consumed 1.5k tokens, $1.25, in 2 runs";
const compared = { kind: "compared", open: 3, isWhole: true, standing: 2, waiting: 1 };
const usage = { ...NO_USAGE, inputTokens: 1_000, outputTokens: 500, costMicroUsd: 1_250_000 };

const showAll = (issues: readonly IssueFound[], forge: object = compared, runs = 2) =>
  listLinesOfIssuesFound(IssuesFoundSchema.parse({ forge, consumed: { days: 7, runs, usage }, issues }));

const showOneInItsGroup = (told: object) => showAll([issueFound(told)]).slice(1, -1);

describe("the first line of what is told of the open issues", () => {
  it("says how many are open, how many answers stand, how many wait, and what the readings consumed", () => {
    expect(showAll([])).toEqual([
      `3 open issues, 2 with an answer that stands, 1 waiting to be read; ${CONSUMED}`,
      "no issue has an answer yet",
      LAST_LINE,
    ]);
  });

  it("says of one issue and of one run that they are one", () => {
    const [first] = showAll([], { ...compared, open: 1, standing: 0 }, 1);
    expect(first).toBe(
      "1 open issue, 0 with an answer that stands, 1 waiting to be read; the readings of the last 7 days consumed 1.5k tokens, $1.25, in 1 run",
    );
  });

  it.each([
    [
      "the project does not ask for it",
      { kind: "not_asked" },
      "the issues of this project are not read",
      ["the file of the project does not ask for it: the key read, in its issues, does"],
    ],
    [
      "the list could not be read",
      { kind: "not_read", why: "GitHub\nis \u001b[2Jaway." },
      "how many issues are open is not known",
      [
        "the list of the open issues could not be read, and an issue below may be closed since: GitHub is away.",
      ],
    ],
    [
      "the list was cut short",
      { ...compared, isWhole: false },
      "3 open issues, 2 with an answer that stands, 1 waiting to be read",
      ["the project has more open issues than boros lists, and the newest ones are not counted"],
    ],
    [
      "nothing says what changed since",
      { kind: "not_compared", open: 3, isWhole: true, why: "GitHub\nis \u001b[2Jaway." },
      "3 open issues, how many of the answers stand is not known",
      ["what changed since the answers could not be read: GitHub is away."],
    ],
    [
      "nothing says what changed since in a list that was cut short",
      { kind: "not_compared", open: 3, isWhole: false, why: "So." },
      "3 open issues, how many of the answers stand is not known",
      [
        "the project has more open issues than boros lists, and the newest ones are not counted",
        "what changed since the answers could not be read: So.",
      ],
    ],
  ])("is followed by a line that says so when %s", (_when, forge, first, notes) => {
    expect(showAll([], forge)).toEqual([
      `${first}; ${CONSUMED}`,
      ...notes,
      "no issue has an answer yet",
      LAST_LINE,
    ]);
  });
});

describe("the issues, as a person reads them", () => {
  it("come in groups by kind of answer, each with its count, whatever kinds are missing", () => {
    const issues = [
      issueFound({ number: 2, answer: ANSWERS.needs_decision }),
      issueFound({ number: 4 }),
      issueFound({ number: 5, title: "Sell pens" }),
      issueFound({ number: 1, answer: ANSWERS.not_known, state: "waits" }),
    ];
    expect(showAll(issues).slice(1)).toEqual([
      "needs a decision: 1",
      "  #2  Sell books",
      "    to decide: Which shop?",
      "done: 2",
      "  #4  Sell books",
      "    done by the commit 0123456789",
      "  #5  Sell pens",
      "    done by the commit 0123456789",
      "not known: 1",
      "  #1  Sell books  (waits to be read again)",
      "    why: the reader said nothing of it",
      LAST_LINE,
    ]);
  });

  it.each([
    [ANSWERS.needs_decision, "needs a decision", "to decide: Which shop?"],
    [ANSWERS.done, "done", "done by the commit 0123456789"],
    [ANSWERS.same_as, "the same as another", "the same as #7"],
    [{ ...ANSWERS.same_as, adds: "Pens." }, "the same as another", "the same as #7, and it adds: Pens."],
    [ANSWERS.out_of_date, "out of date", "what changed: The shop moved."],
    [ANSWERS.partly_done, "partly done", "missing: Maps are sold.; Pens too."],
    [ANSWERS.too_large, "too large", "to divide in 2: Books; Maps"],
    [ANSWERS.worth_doing, "worth doing", "a defect, small work: Books are sold at a wrong price."],
    [
      worthDoing({ work: "improvement", size: "large" }),
      "worth doing",
      "an improvement, large work: Books are sold at a wrong price.",
    ],
    [
      worthDoing({ work: "clean_up", size: "medium" }),
      "worth doing",
      "a clean-up, medium work: Books are sold at a wrong price.",
    ],
    [ANSWERS.not_known, "not known", "why: the reader said nothing of it"],
  ])("say of %j what matters for its kind", (answer, heading, sentence) => {
    expect(showOneInItsGroup({ answer })).toEqual([`${heading}: 1`, "  #4  Sell books", `    ${sentence}`]);
  });

  it("mark nothing on an answer that was not compared", () => {
    expect(showOneInItsGroup({ state: "not_compared" })[1]).toBe("  #4  Sell books");
  });

  it("let no text of an issue or of an agent command the terminal, add a line or pass the length of one", () => {
    const printed = `\u001b[31mSell\u001b[39m\nbooks\u202e ${"w".repeat(MAX_SUMMARY_CHARS)}`;
    const cut = (start: string) =>
      `${`${start}Sell books ${"w".repeat(MAX_SUMMARY_CHARS)}`.slice(0, MAX_SUMMARY_CHARS - " [cut]".length)} [cut]`;
    const answer = { kind: "not_known", why: printed };
    expect(showOneInItsGroup({ title: printed, answer })).toEqual([
      "not known: 1",
      `  #4  ${cut("")}`,
      `    ${cut("why: ")}`,
    ]);
  });
});
