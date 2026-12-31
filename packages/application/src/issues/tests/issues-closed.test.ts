import { InstantSchema, MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { listWhatWaitsForOwner } from "../../notifications/waiting-for-owner.ts";
import { reportOf } from "../../reports/report.ts";
import { summaryOf } from "../../reports/summary.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, type Death, everyDeath, mortal } from "../../testing/deaths.ts";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { type IssuesUnderReading, issuesUnderReading, worthDoing } from "../../testing/readings-of-issues.ts";
import { readOpenIssues } from "../issues-reading.ts";

const QUESTION = { kind: "needs_decision", question: "Which?", choices: ["A", "B"], wouldChoose: "A" };
const NOTHING_WRONG = { problems: [] };

async function lookLater({ clock, read }: IssuesUnderReading) {
  clock.advance(MS_PER_MINUTE);
  return read();
}

async function issuesAnswered(...answers: readonly object[]): Promise<IssuesUnderReading> {
  const under = issuesUnderReading({ issues: answers.length });
  under.answerWith(Object.fromEntries(answers.map((answer, place) => [place + 1, answer])));
  expect(await under.read()).toEqual(NOTHING_WRONG);
  return under;
}

const listClosed = async ({ looks }: IssuesUnderReading) =>
  (await looks()).flatMap(({ issues }) =>
    issues?.kind === "closed" ? [issues.issues.map(({ number }) => number)] : [],
  );

const listWaiting = async ({ app, project }: IssuesUnderReading) => {
  const waiting = await app.store.transaction((tx) =>
    listWhatWaitsForOwner(tx, project, { streams: [], policy: TEST_POLICY }),
  );
  return waiting.map((wait) => (wait.kind === "decision" ? wait.issue.number : wait.kind));
};

describe("an issue that needs a decision and was closed", () => {
  it("is recorded as closed once, with no other request to the forge, and waits no longer", async () => {
    const under = await issuesAnswered(QUESTION, QUESTION, QUESTION);
    const { openIssues, project, answerOf, asked } = under;
    expect(await listWaiting(under)).toEqual([1, 2, 3]);
    openIssues.close(project, 1);
    openIssues.close(project, 3);
    const listed = openIssues.timesListed;
    openIssues.commentsAskedOf.length = 0;

    expect(await lookLater(under)).toEqual(NOTHING_WRONG);
    expect(await listClosed(under)).toEqual([[1, 3]]);
    expect(await listWaiting(under)).toEqual([2]);
    expect(await answerOf(1)).toBeUndefined();

    await lookLater(under);
    expect(await listClosed(under)).toEqual([[1, 3]]);
    expect(openIssues.timesListed).toBe(listed + 2);
    expect(openIssues.commentsAskedOf).toEqual([]);
    expect(asked()).toHaveLength(1);
  });

  it("is recorded beside another one that was read in the same round and closed before it", async () => {
    const under = await issuesAnswered(QUESTION, QUESTION);
    for (const issue of [1, 2]) {
      under.openIssues.close(under.project, issue);
      await lookLater(under);
    }
    expect(await listClosed(under)).toEqual([[1], [2]]);
    const names = (await under.looks()).flatMap(({ run, issues }) =>
      issues?.kind === "closed" ? [run] : [],
    );
    expect(names).toEqual([1, 2].map(() => expect.stringMatching(/^propose-issues-closed-./)));
    expect(new Set(names).size).toBe(2);
    expect(await listWaiting(under)).toEqual([]);
  });

  it("counts as no run and no cost in the report and the summary", async () => {
    const under = await issuesAnswered(QUESTION);
    const { openIssues, project, looks, clock, app } = under;
    const countLooks = async () => {
      const recorded = await looks();
      const since = InstantSchema.parse(0);
      return [reportOf([], undefined, 0, recorded).looks, summaryOf([], since, clock.now(), recorded).looks];
    };
    const one = { runs: 1, askedForWork: 0, usage: app.world.usage };
    clock.advance(1);
    expect(await countLooks()).toEqual([one, one]);
    openIssues.close(project, 1);
    await lookLater(under);
    clock.advance(1);
    expect(await listClosed(under)).toEqual([[1]]);
    expect(await countLooks()).toEqual([one, one]);
  });

  it("is read as one with no answer when it is opened again, and recorded again when it is closed again", async () => {
    const under = await issuesAnswered(QUESTION);
    const { openIssues, project, numbersAsked } = under;
    openIssues.close(project, 1);
    await lookLater(under);
    expect(openIssues.open(project)).toBe(1);
    await lookLater(under);
    expect(numbersAsked()).toEqual([[1], [1]]);
    expect(await listWaiting(under)).toEqual([1]);

    openIssues.close(project, 1);
    await lookLater(under);
    expect(await listClosed(under)).toEqual([[1], [1]]);
    expect(await listWaiting(under)).toEqual([]);
  });

  it("is not recorded from a list cut short, and is from the next whole one, without those left out", async () => {
    const under = await issuesAnswered(QUESTION, QUESTION, QUESTION);
    const { openIssues, project } = under;
    openIssues.close(project, 2);
    openIssues.mostListed = 1;
    await lookLater(under);
    expect(await listClosed(under)).toEqual([]);
    expect(await listWaiting(under)).toEqual([1, 2, 3]);

    openIssues.mostListed = Number.POSITIVE_INFINITY;
    await lookLater(under);
    expect(await listClosed(under)).toEqual([[2]]);
    expect(await listWaiting(under)).toEqual([1, 3]);
  });

  it("is not recorded while the forge fails", async () => {
    const under = await issuesAnswered(QUESTION);
    const { openIssues, project } = under;
    openIssues.close(project, 1);
    openIssues.onList = () => {
      throw new Error("GitHub is away.");
    };
    expect(await lookLater(under)).toEqual({ problems: ["The open issues were not read. GitHub is away."] });
    expect(await listClosed(under)).toEqual([]);
    expect(await listWaiting(under)).toEqual([1]);
  });

  it("is alone in being recorded: an issue with another answer keeps it", async () => {
    const under = await issuesAnswered(worthDoing(), QUESTION);
    const { openIssues, project, answerOf } = under;
    openIssues.close(project, 1);
    openIssues.close(project, 2);
    await lookLater(under);
    expect(await listClosed(under)).toEqual([[2]]);
    expect((await answerOf(1))?.answer.kind).toBe("worth_doing");
  });

  it("leaves one record when the same look is taken twice at once", async () => {
    const under = await issuesAnswered(QUESTION);
    const { openIssues, project, read, clock } = under;
    openIssues.close(project, 1);
    clock.advance(1);
    expect(await Promise.all([read(), read()])).toEqual([NOTHING_WRONG, NOTHING_WRONG]);
    expect(await listClosed(under)).toEqual([[1]]);
  });

  it("is recorded also when the answer comes after it was closed, from a round that was under way", async () => {
    const under = issuesUnderReading({ issues: 1 });
    const { app, answerWith, openIssues, project, looks } = under;
    app.world.onPropose = () => ({ kind: "failed", why: "It broke." });
    await under.read();
    openIssues.close(project, 1);
    answerWith({ 1: QUESTION });
    expect(await lookLater(under)).toEqual(NOTHING_WRONG);
    expect((await looks()).map(({ issues }) => issues?.kind)).toEqual(["asked", undefined, "read", "closed"]);
    expect(await listWaiting(under)).toEqual([]);
  });

  it("does not end the wait of a round that its runtime put off in the same look", async () => {
    const under = await issuesAnswered(QUESTION);
    const { app, clock, openIssues, project, asked } = under;
    openIssues.open(project);
    openIssues.close(project, 1);
    const until = InstantSchema.parse(clock.now() + 5 * MS_PER_MINUTE);
    app.world.onPropose = () => ({ kind: "postponed", why: "Out of quota.", until });
    const held = { problems: ["The open issues were not read. Out of quota."] };
    expect(await lookLater(under)).toEqual(held);
    expect(await listClosed(under)).toEqual([[1]]);
    expect(await lookLater(under)).toEqual(held);
    expect(asked()).toHaveLength(2);
  });
});

describe("the process dying while a closed issue is recorded", () => {
  const LISTED = 1;
  const TRUNK_READ = 1;
  const CALLS = LISTED + TRUNK_READ;

  async function oneIssueClosed(): Promise<IssuesUnderReading> {
    const under = await issuesAnswered(QUESTION);
    under.openIssues.close(under.project, 1);
    under.clock.advance(1);
    return under;
  }

  it("dies at every call that it makes outside", async () => {
    const { app, project } = await oneIssueClosed();
    expect(await callsIn(app, (living) => readOpenIssues(living, project))).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: the next boros leaves one record",
    async (death: Death) => {
      const under = await oneIssueClosed();
      const { app, project, clock, openIssues } = under;
      const dying = mortal(app, death);
      await Promise.race([readOpenIssues(dying.app, project), dying.died]);
      await dying.atRest();
      expect(await listClosed(under)).toEqual(death.atCall > LISTED ? [[1]] : []);

      clock.advance(MS_PER_MINUTE);
      const { store, world } = app;
      const ids = sequentialIds("second");
      const survivor = testApplication({ store, world, project, clock, openIssues, ids });
      expect(await readOpenIssues(survivor, project)).toEqual(NOTHING_WRONG);
      expect(await listClosed(under)).toEqual([[1]]);
      expect(await listWaiting(under)).toEqual([]);
    },
  );
});
