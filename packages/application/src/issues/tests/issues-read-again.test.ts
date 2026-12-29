import { MS_PER_DAY } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  BOOKS_FILE,
  issuesUnderReading,
  readUntilNoneIsDue,
  worthDoing,
} from "../../testing/readings-of-issues.ts";
import { DAYS_BEFORE_READ_AGAIN } from "../issues-due.ts";

const WAIT_MS = DAYS_BEFORE_READ_AGAIN * MS_PER_DAY;
const OUT_OF_DATE = { kind: "out_of_date", changed: "Books have a price." };
const TOO_LARGE = {
  kind: "too_large",
  parts: ["Books", "Maps"].map((title) => ({ title, trueWhenDone: `${title} are sold.` })),
};

describe("the issues whose answer is out of date", () => {
  it("are read in the order in which they were read last, five in a run, the unchanged ones not asked about", async () => {
    const under = issuesUnderReading({ issues: 7 });
    const { openIssues, project, numbersAsked, clock } = under;
    await readUntilNoneIsDue(under);
    openIssues.change(project, 1, { title: "Another 1" });
    openIssues.commentsAskedOf.length = 0;
    await readUntilNoneIsDue(under);
    expect(openIssues.commentsAskedOf).toEqual([1]);
    for (let issue = 1; issue <= 7; issue += 1)
      openIssues.change(project, issue, { title: `Other ${issue}` });
    await under.read();
    expect(numbersAsked().slice(2)).toEqual([[1], [2, 3, 4, 5, 6]]);
    clock.advance(1);
    await under.read();
    expect(numbersAsked().at(-1)).toEqual([7, 1]);
  });

  it("ask the trunk once what changed since a commit that several of them rest on", async () => {
    const under = issuesUnderReading({ issues: 2 });
    under.answerWith({ 1: worthDoing(), 2: worthDoing() });
    await under.read();
    const { world } = under.app;
    const list = world.listPathsChangedOnTrunk;
    let times = 0;
    world.listPathsChangedOnTrunk = (...asked) => {
      times += 1;
      return list(...asked);
    };
    under.clock.advance(WAIT_MS);
    await under.read();
    expect(times).toBe(1);
    expect(under.asked()).toHaveLength(1);
  });

  it("keep the address of their page beside the answer", async () => {
    const under = issuesUnderReading();
    under.openIssues.open(under.project, { page: "https://github.com/acme/shop/issues/1" });
    await under.read();
    expect((await under.answerOf(1))?.page).toBe("https://github.com/acme/shop/issues/1");
  });

  it.each<[boolean, string, (trunk: string) => object]>([
    [true, "a file", () => worthDoing()],
    [false, "a commit alone", (commit) => ({ ...OUT_OF_DATE, proof: { kind: "commit", commit } })],
    [false, "another issue", () => ({ kind: "same_as", issue: 2 })],
  ])(
    "are read again or not, %s, when the trunk lost the commit and they rest on %s",
    async (isAgain, _what, answerAt) => {
      const under = issuesUnderReading({ issues: 2 });
      under.answerWith({ 1: answerAt(under.app.world.trunk), 2: TOO_LARGE });
      expect(await under.read()).toEqual({ problems: [] });
      const { repository } = under.app.world.memory;
      repository.trunk = repository.commit(new Map([[BOOKS_FILE, "export const price = 12;\n"]]));
      under.clock.advance(WAIT_MS);
      expect(await under.read()).toEqual({ problems: [] });
      expect(under.numbersAsked()).toEqual(isAgain ? [[1, 2], [1]] : [[1, 2]]);
    },
  );
});

describe("an issue that was read twice", () => {
  it("has the newest of its answers, and the earlier one stays in the log", async () => {
    const { answerWith, read, answerOf, looks, openIssues, project, clock } = issuesUnderReading({
      issues: 2,
    });
    const newer = { kind: "same_as", issue: 2 };
    answerWith({ 1: TOO_LARGE, 2: TOO_LARGE });
    await read();
    openIssues.change(project, 1, { text: "Sell books and maps." });
    clock.advance(1);
    answerWith({ 1: newer });
    await read();
    expect((await answerOf(1))?.answer).toEqual(newer);
    expect((await answerOf(2))?.answer).toEqual(TOO_LARGE);
    const everyAnswer = (await looks()).flatMap(({ issues }) =>
      issues?.kind === "read" ? issues.issues : [],
    );
    expect(everyAnswer.map(({ number, answer }) => [number, answer.kind])).toEqual([
      [1, "too_large"],
      [2, "too_large"],
      [1, "same_as"],
    ]);
  });
});
