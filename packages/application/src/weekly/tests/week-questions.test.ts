import { MAX_SUMMARY_CHARS } from "@boros/kernel";
import { filled } from "@boros/kernel/testing";
import { describe, expect, it } from "vitest";
import { findingOfWeek, streamOfShape, weekToRead } from "../../testing/weekly-readings.ts";
import { MAX_QUESTION_CHARS } from "../week-answer.ts";

const ASKED = "How do others keep a queue short?";
const DROPPED = "A question on how others solve the same was dropped, and its finding stands:";
const books = streamOfShape("books", { retried: true });

async function askedOf(...questions: readonly (string | undefined)[]) {
  const findings = questions.map((question, index) =>
    findingOfWeek({ cause: `Cause ${index}.`, ...(question === undefined ? {} : { question }) }),
  );
  const week = await weekToRead([books], { findings, unexplained: [], trends: [] });
  const { problems } = await week.read();
  const [read] = await week.weeks();
  const kept = read?.kind === "read" ? read.findings : [];
  expect(kept.map(({ cause }) => cause)).toEqual(findings.map(({ cause }) => cause));
  const sent = week.app.world.requests.filter(({ purpose }) => purpose === "research");
  return { problems, kept: kept.map(({ question }) => question), sent: sent.map((run) => run.instructions) };
}

describe("a question of the reading of a week", () => {
  it.each([
    ["a stream", "How do others sell books?", "it holds the name of a stream"],
    ["the project", "How do others run a shop?", "it holds a name of the project"],
    ["an address", "Is example.com right?", "it holds an address"],
    ["a key", `What is ghp_${"a1B2".repeat(9)} for?`, "it holds a key"],
    ["two lines", "How do others\ndo it?", "it is not on one line"],
    ["too many characters", filled("How? ", MAX_QUESTION_CHARS + 1), "it is longer than 200 characters"],
    [
      "a name with a mark that no one sees",
      "How do others sell bo\u200boks?",
      "it holds the name of a stream",
    ],
  ])(
    "that holds %s is dropped and told, is sent to nobody, and its finding stands",
    async (_what, question, why) => {
      expect(await askedOf(question)).toEqual({
        problems: [`${DROPPED} ${why}.`],
        kept: [undefined],
        sent: [],
      });
    },
  );

  it("is kept at its longest, and without the marks that no one sees", async () => {
    const longest = filled("How? ", MAX_QUESTION_CHARS);
    const { problems, kept } = await askedOf(longest, ` How do\u200b others? `);
    expect(problems).toEqual([]);
    expect(kept).toEqual([longest, "How do others?"]);
  });

  it("is one of two at most: the first two that may leave, and the others are told", async () => {
    const { problems, kept, sent } = await askedOf(
      undefined,
      "What is a shop?",
      ASKED,
      "Why two?",
      "Why three?",
    );
    expect(kept).toEqual([undefined, undefined, ASKED, "Why two?", undefined]);
    expect(problems).toEqual([
      `${DROPPED} it holds a name of the project.`,
      `${DROPPED} a reading asks 2 at most.`,
    ]);
    expect(sent).toEqual([`1. ${ASKED}\n2. Why two?`]);
  });

  it("that is blank is none, and is not told", async () => {
    expect(await askedOf("  ")).toEqual({ problems: [], kept: [undefined], sent: [] });
  });

  it("has the names that it may not hold read only when one is asked, and a long failure of that is cut", async () => {
    const answerWith = (more: object) => ({ findings: [findingOfWeek(more)], unexplained: [], trends: [] });
    const failAt = async (answer: object) => {
      const { app, read } = await weekToRead([books], answer);
      app.world.listFilesOfTrunk = async () => {
        throw new Error("w".repeat(MAX_SUMMARY_CHARS + 1));
      };
      return (await read()).problems;
    };
    expect(await failAt(answerWith({}))).toEqual([]);
    const [problem = ""] = await failAt(answerWith({ question: ASKED }));
    expect(problem.slice(problem.indexOf("www"))).toHaveLength(MAX_SUMMARY_CHARS);
  });

  it("is not asked when the names that it may not hold cannot be read", async () => {
    const answer = { findings: [findingOfWeek({ question: ASKED })], unexplained: [], trends: [] };
    const { app, read, weeks } = await weekToRead([books], answer);
    app.world.listFilesOfTrunk = async () => {
      throw new Error("The disk is gone.");
    };
    expect(await read()).toEqual({
      problems: [
        "No question on how others solve the same is asked, and the findings stand: the names that one may not hold could not be read. The disk is gone.",
      ],
    });
    const [week] = await weeks();
    expect(week).toMatchObject({ kind: "read", findings: [{ cause: "Nobody ran them." }] });
    expect(JSON.stringify(week)).not.toContain(ASKED);
  });
});
