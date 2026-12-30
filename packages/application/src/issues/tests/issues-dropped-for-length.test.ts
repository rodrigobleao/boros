import { CommitIdSchema, EffectIdSchema, InstantSchema, MS_PER_DAY, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { IssueRead } from "../../reports/issue-answer.ts";
import type { Look } from "../../reports/look.ts";
import { issuesUnderReading, START_OF_READINGS, worthDoing } from "../../testing/readings-of-issues.ts";
import { zodSays } from "../../testing/zod-says.ts";
import { DAYS_BEFORE_READ_AGAIN } from "../issues-due.ts";

const NO_FORM = "it is not in the form asked. What was wrong:";
const PASSED = "its request and the reference to the issue pass 2000 characters";
const TOO_BIG = `${NO_FORM} answer.request (Too big: expected string to have <=2000 characters).`;
const WAIT_MS = DAYS_BEFORE_READ_AGAIN * MS_PER_DAY;

async function readingAfterAnswerDropped(why: string, perDay = 40) {
  const under = issuesUnderReading({ issues: 1, read: { perDay } });
  await under.read();
  const [asked, dropped] = await under.looks();
  if (asked?.issues?.kind !== "asked") throw new Error("Nothing was asked.");
  const issues: IssueRead[] = asked.issues.issues.map((issue) => ({
    ...issue,
    answer: { kind: "not_known", why },
  }));
  const look: Look = {
    run: EffectIdSchema.parse("propose-issues-7-1"),
    organization: under.project.organization,
    project: under.project.id,
    recordedAt: InstantSchema.parse(START_OF_READINGS + MS_PER_DAY),
    usage: NO_USAGE,
    ending: dropped?.ending ?? "answered",
    opened: [],
    issues: { kind: "read", round: "issues-7", commit: CommitIdSchema.parse(under.app.world.trunk), issues },
  };
  await under.app.store.transaction((tx) => tx.recordLook(look));
  under.clock.advance(MS_PER_DAY + 1);
  return { ...under, timesAsked: () => under.asked().length - 1 };
}

describe("an issue whose answer an older boros dropped because its request was too long", () => {
  it("is known by the words that the schema library wrote", () => {
    const said = zodSays(z.string().max(2_000), "x".repeat(2_001));
    expect(TOO_BIG).toBe(`${NO_FORM} answer.request (${said}).`);
  });

  it.each([
    PASSED,
    TOO_BIG,
    "its request and the reference to the issue pass 8000 characters",
    `${NO_FORM} answer.request (Too big: expected string to have <=8000 characters).`,
  ])("is read again at once: %s", async (why) => {
    const { read, answerWith, answerOf, timesAsked } = await readingAfterAnswerDropped(why);
    answerWith({ 1: worthDoing() });
    expect(await read()).toEqual({ problems: [] });
    expect(timesAsked()).toBe(1);
    expect((await answerOf(1))?.answer.kind).toBe("worth_doing");
  });

  it.each([PASSED, TOO_BIG])(
    "is read again once, and waits its days when it is not known for another reason then: %s",
    async (why) => {
      const { read, clock, timesAsked } = await readingAfterAnswerDropped(why);
      await read();
      expect(timesAsked()).toBe(1);
      clock.advance(WAIT_MS - 1);
      await read();
      expect(timesAsked()).toBe(1);
      clock.advance(1);
      await read();
      expect(timesAsked()).toBe(2);
    },
  );

  it("comes after the issues with no answer, and within the limit of the day", async () => {
    const { read, clock, openIssues, project, numbersAsked } = await readingAfterAnswerDropped(PASSED, 2);
    openIssues.open(project);
    await read();
    clock.advance(MS_PER_DAY - 2);
    await read();
    expect(numbersAsked().slice(1)).toEqual([[2]]);
    clock.advance(2);
    await read();
    expect(numbersAsked().slice(1)).toEqual([[2], [1]]);
  });

  it.each([
    "the reader said nothing of it",
    `${NO_FORM} answer.request (Too small: expected string to have >=1 characters).`,
    `${NO_FORM} answer.worth (Too big: expected string to have <=2000 characters).`,
    `${NO_FORM} answer.request (Too big: expected string to have <=2000 characters); answer.size (Invalid input).`,
    `its reader gave no answer. ${PASSED}`,
  ])("is not read again before its days for another reason: %s", async (why) => {
    const { read, clock, timesAsked } = await readingAfterAnswerDropped(why);
    await read();
    clock.advance(WAIT_MS - 2);
    await read();
    expect(timesAsked()).toBe(0);
    clock.advance(1);
    await read();
    expect(timesAsked()).toBe(1);
  });
});
