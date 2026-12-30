import { MAX_OWN_REQUEST_CHARS, MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stopStrays } from "../../agent/work.ts";
import { looksCounted } from "../../reports/look.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, type Death, everyDeath, mortal } from "../../testing/deaths.ts";
import { testApplication } from "../../testing/fakes.ts";
import {
  answerTwice,
  isSecondQuestion,
  issuesUnderReading,
  worthDoing,
} from "../../testing/readings-of-issues.ts";
import { readOpenIssues } from "../issues-reading.ts";

const LISTED = 1;
const TRUNK_READ = 1;
const COMMENTS_READ = 2;
const FIRST_RUN = 1;
const FILES_LOOKED_FOR = 2;
const SECOND_RUN = 1;
const CALLS = LISTED + TRUNK_READ + COMMENTS_READ + FIRST_RUN + FILES_LOOKED_FOR + SECOND_RUN;
const TOO_LONG = "x".repeat(MAX_OWN_REQUEST_CHARS + 1);

function twoRequestsTooLong() {
  const under = issuesUnderReading({ issues: 2 });
  const tooLong = worthDoing({ request: TOO_LONG });
  answerTwice(under, { 1: tooLong, 2: tooLong }, () => ({
    issues: [
      { number: 1, request: "Sell books." },
      { number: 2, request: TOO_LONG },
    ],
  }));
  return under;
}

describe("the process dying while a reader of issues is asked twice", () => {
  it("dies at every call that it makes outside", async () => {
    const { app, project } = twoRequestsTooLong();
    expect(await callsIn(app, (living) => readOpenIssues(living, project))).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: the next boros ends with both answers, from one first run and one second",
    async (death: Death) => {
      const { app, project, clock, openIssues, asked, looks, answerOf } = twoRequestsTooLong();
      const dying = mortal(app, death);
      await Promise.race([readOpenIssues(dying.app, project), dying.died]);
      await dying.atRest();

      clock.advance(MS_PER_MINUTE);
      const { store, world } = app;
      const ids = sequentialIds("second");
      const survivor = testApplication({ store, world, project, clock, openIssues, ids });
      expect(await stopStrays(survivor)).toBe(0);
      const isAnswered = (await looks()).some(({ issues }) => issues?.kind === "read");
      if (!isAnswered) expect(await readOpenIssues(survivor, project)).toEqual({ problems: [] });

      expect(asked().map(isSecondQuestion)).toEqual([false, true]);
      const [first, second] = asked();
      expect(second).toMatchObject({ route: first?.route, session: `session-of-${first?.run.id}` });
      expect((await looks()).filter(({ issues }) => issues?.kind === "read")).toHaveLength(1);
      expect(looksCounted(await looks(), () => true).runs).toBe(2);
      expect((await answerOf(1))?.answer).toMatchObject({ request: "Sell books.\n\nRefs #1" });
      expect((await answerOf(2))?.answer).toMatchObject({ requestTooLong: { chars: 8_010, limit: 8_000 } });
    },
  );
});
