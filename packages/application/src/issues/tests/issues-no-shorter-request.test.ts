import { addUsage, InstantSchema, MS_PER_MINUTE, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { Closing, giveUpLongWaitsOnClosing, WaitGivenUp } from "../../agent/closing.ts";
import { looksCounted } from "../../reports/look.ts";
import { testApplication } from "../../testing/fakes.ts";
import { TEXT_WITH_KEY, TEXT_WITH_MARK } from "../../testing/printed-keys.ts";
import {
  answerTwice,
  isSecondQuestion,
  issuesUnderReading,
  START_OF_READINGS,
  worthDoing,
} from "../../testing/readings-of-issues.ts";
import { until as waitUntilTrue } from "../../testing/requests.ts";
import {
  BOTH_RUNS,
  firstIssueTooLong,
  LONGEST_THAT_FITS,
  REFERENCE,
  ROUND,
  requests,
  SHORTER,
  TOO_LONG,
  withoutRequest,
} from "../../testing/requests-too-long.ts";
import { tellWhatIssuesCameTo } from "../issues-found.ts";
import { readOpenIssues } from "../issues-reading.ts";

describe("a second question that brings no shorter request", () => {
  const NONE_CAME = "No shorter request came for #1, and what was said stands without one.";
  const until = InstantSchema.parse(START_OF_READINGS + 60 * MS_PER_MINUTE);

  it.each<[string, unknown, string, string[]]>([
    ["one character over the limit", requests({ 1: `y${LONGEST_THAT_FITS}` }), "answered", []],
    ["an empty request", requests({ 1: " " }), "answered", []],
    ["an entry with no request", { issues: [{ number: 1 }] }, "answered", []],
    ["the request of another issue", requests({ 2: SHORTER }), "answered", []],
    ["a failure", { kind: "failed", why: "It broke." }, "failed", [`${NONE_CAME} It broke.`]],
    [
      "a request that its runtime refused",
      { kind: "invalid_request", why: "Too much." },
      "failed",
      [`${NONE_CAME} Too much.`],
    ],
    [
      "a run that was put off",
      { kind: "postponed", why: "Out of quota.", until },
      "postponed",
      [`${NONE_CAME} Out of quota.`],
    ],
    [
      "a failure that prints a key",
      { kind: "failed", why: TEXT_WITH_KEY },
      "failed",
      [`${NONE_CAME} ${TEXT_WITH_MARK}`],
    ],
  ])(
    "leaves the answer standing, asks no third time and puts nothing off: %s",
    async (...[, second, ending, problems]) => {
      const { app, read, answerOf, looks, runs, openIssues, project, clock } = firstIssueTooLong(second);
      expect(await read()).toEqual({ problems });
      expect((await answerOf(1))?.answer).toStrictEqual(withoutRequest());
      expect((await looks()).map((look) => [look.run, look.ending, look.usage, look.issues?.kind])).toEqual([
        [`${ROUND}-asked`, "answered", NO_USAGE, "asked"],
        [`${ROUND}-1`, "answered", app.world.usage, "read"],
        [`${ROUND}-again`, ending, app.world.usage, undefined],
      ]);
      clock.advance(1);
      expect(await read()).toEqual({ problems: [] });
      expect(runs()).toEqual(BOTH_RUNS);
      openIssues.open(project);
      await read();
      expect(runs()).toHaveLength(3);
    },
  );

  it("leaves the answer standing when it is answered in another form", async () => {
    const under = issuesUnderReading({ issues: 2 });
    const tooLong = worthDoing({ request: TOO_LONG });
    answerTwice(under, { 1: tooLong, 2: tooLong }, () => ({ requests: [] }));
    const { problems } = await under.read();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(
      /^No shorter request came for #1, #2, and what was said stands without one\. The reader ended without the requests that were asked\. What was wrong: issues \(/,
    );
    for (const issue of [1, 2]) expect((await under.answerOf(issue))?.answer).toStrictEqual(withoutRequest());
    const usage = under.app.world.usage;
    expect((await under.looks()).at(-1)).toMatchObject({ run: `${ROUND}-again`, ending: "answered", usage });
    await under.read();
    expect(under.asked()).toHaveLength(2);
  });

  it("leaves the answer standing when its run ends without a report", async () => {
    const { app, read, answerOf, looks, runs } = firstIssueTooLong(undefined);
    const { onPropose } = app.world;
    app.world.onPropose = (request) => {
      if (isSecondQuestion(request)) throw new Error("The run ended without a report.");
      return onPropose(request);
    };
    expect(await read()).toEqual({ problems: [`${NONE_CAME} The run ended without a report.`] });
    expect((await answerOf(1))?.answer).toStrictEqual(withoutRequest());
    expect((await looks()).at(-1)).toMatchObject({
      run: `${ROUND}-again`,
      ending: "failed",
      usage: NO_USAGE,
    });
    await read();
    expect(runs()).toEqual(BOTH_RUNS);
  });
});

describe("what a round with two questions consumed", () => {
  it.each<[string, unknown]>([
    ["when both were answered", requests({ 1: SHORTER })],
    ["when the second one failed", { kind: "failed", why: "It broke." }],
  ])("is counted whole, and its issue once: %s", async (_when, second) => {
    const under = firstIssueTooLong(second);
    const { app, project, read, looks, clock, openIssues, runs } = under;
    await read();
    const usage = addUsage(app.world.usage, app.world.usage);
    expect(looksCounted(await looks(), () => true)).toEqual({ runs: 2, askedForWork: 0, usage });
    const { consumed } = await tellWhatIssuesCameTo(app, project);
    expect(consumed).toMatchObject({ runs: 2, usage });

    openIssues.open(project);
    openIssues.open(project);
    clock.advance(1);
    const projectOfTwoADay = {
      ...project,
      issues: project.issues && { ...project.issues, read: { perDay: 2 } },
    };
    await readOpenIssues(app, projectOfTwoADay);
    expect(runs()).toHaveLength(3);
    expect(under.numbersAsked().at(-1)).toEqual([2]);
  });

  it("is recorded with the answers or not at all, and the next reading takes both from their runs", async () => {
    const { app, project, read, looks, runs, answerOf } = firstIssueTooLong(requests({ 1: SHORTER }));
    const { store } = app;
    const transaction: typeof store.transaction = (work) =>
      store.transaction((tx) =>
        work({
          ...tx,
          recordLook: (look) => {
            if (look.run === `${ROUND}-again`) throw new Error("The disk is full.");
            return tx.recordLook(look);
          },
        }),
      );
    expect(await readOpenIssues({ ...app, store: { ...store, transaction } }, project)).toEqual({
      problems: ["The open issues were not read. The disk is full."],
    });
    expect((await looks()).map(({ issues }) => issues?.kind)).toEqual(["asked"]);
    expect(await read()).toEqual({ problems: [] });
    expect(runs()).toEqual(BOTH_RUNS);
    expect((await answerOf(1))?.answer).toMatchObject({ request: `${SHORTER}${REFERENCE}` });
  });

  it("is counted also when the round goes on after nothing is left to ask", async () => {
    const under = issuesUnderReading({ issues: 2 });
    const { app, project, openIssues, clock, answerOf, looks, asked } = under;
    const second = Promise.withResolvers<object>();
    const first = { 1: worthDoing({ request: TOO_LONG, comesAfter: [2] }), 2: { kind: "same_as", issue: 1 } };
    answerTwice(under, first, () => second.promise);
    const closing = new Closing();
    const reading = readOpenIssues(giveUpLongWaitsOnClosing(app, closing), project);
    await waitUntilTrue(() => asked().length === 2);
    closing.beginClosing();
    await expect(reading).rejects.toBeInstanceOf(WaitGivenUp);
    expect((await looks()).map(({ issues }) => issues?.kind)).toEqual(["asked"]);
    second.resolve(requests({ 1: SHORTER }));
    await waitUntilTrue(async () => (await app.world.list()).length === 0);

    openIssues.close(project, 2);
    const { store, world } = app;
    await readOpenIssues(testApplication({ store, world, project, clock, openIssues }), project);
    expect(asked()).toHaveLength(2);
    expect((await answerOf(1))?.answer).toMatchObject({ kind: "not_known" });
    expect((await looks()).at(-1)).toMatchObject({ run: `${ROUND}-again`, usage: app.world.usage });
  });
});
