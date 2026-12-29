import { InstantSchema, MS_PER_DAY, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type Look, looksCounted } from "../../reports/look.ts";
import { TEST_POLICY } from "../../testing/fakes.ts";
import {
  type IssuesUnderReading,
  issuesUnderReading,
  readUntilNoneIsDue,
  worthDoing,
} from "../../testing/readings-of-issues.ts";
import { tellWhatIssuesCameTo } from "../issues-found.ts";

const LOOK_MS = 5 * MS_PER_MINUTE;

async function lookTimes({ read, clock }: IssuesUnderReading, times: number): Promise<void> {
  for (let look = 0; look < times; look += 1) {
    clock.advance(LOOK_MS);
    await read();
  }
}

async function threeIssuesReadAndLeftAlone(): Promise<IssuesUnderReading> {
  const under = issuesUnderReading({ issues: 3 });
  under.answerWith({ 1: worthDoing(), 2: worthDoing(), 3: worthDoing() });
  await readUntilNoneIsDue(under);
  under.openIssues.commentsAskedOf.length = 0;
  return under;
}

const listUnchanged = (looks: readonly Look[]) =>
  looks.flatMap(({ issues }) => (issues?.kind === "unchanged" ? [issues.issues] : []));

describe("an issue that moved and says what it said, as after a comment of a stranger", () => {
  it("has its comments asked for once, by the look that compares it, and again only when it moves again", async () => {
    const under = await threeIssuesReadAndLeftAlone();
    const { openIssues, project, asked } = under;
    openIssues.comment(project, 1, "eve", "Me too.");
    openIssues.comment(project, 3, "eve", "Me too.");
    await lookTimes(under, 4);
    expect(openIssues.commentsAskedOf).toEqual([1, 3]);
    openIssues.comment(project, 1, "eve", "And again.");
    await lookTimes(under, 4);
    expect(openIssues.commentsAskedOf).toEqual([1, 3, 1]);
    expect(asked()).toHaveLength(1);
  });

  it("is recorded as compared, once for each time it moved, which counts as no run and no reading", async () => {
    const under = await threeIssuesReadAndLeftAlone();
    const { openIssues, project, looks, app } = under;
    const before = await looks();
    await lookTimes(under, 2);
    expect(await looks()).toEqual(before);
    openIssues.comment(project, 2, "eve", "Me too.");
    const [, moved] = (await openIssues.listOpenIssues(project)).issues;
    await lookTimes(under, 1);
    expect((await looks()).at(-1)?.run).toBe(`propose-issues-${under.clock.now()}-unchanged`);
    await lookTimes(under, 1);
    expect(listUnchanged(await looks())).toEqual([[{ number: 2, changedAt: moved?.changedAt }]]);
    expect(looksCounted(await looks(), () => true)).toEqual(looksCounted(before, () => true));
    expect(app.world.log).toHaveLength(1);
  });

  it("is told with the answer that stands, and its comments are not asked for once it was compared", async () => {
    const under = await threeIssuesReadAndLeftAlone();
    const { openIssues, project, app } = under;
    openIssues.comment(project, 2, "eve", "Me too.");
    await lookTimes(under, 1);
    openIssues.commentsAskedOf.length = 0;
    const { forge, issues } = await tellWhatIssuesCameTo(app, project);
    expect(forge).toMatchObject({ standing: 3, waiting: 0 });
    expect(issues.map(({ number, answer }) => [number, answer.kind])).toEqual(
      [1, 2, 3].map((number) => [number, "worth_doing"]),
    );
    expect(openIssues.commentsAskedOf).toEqual([]);
  });

  it("is read again when one of its people writes after it was compared", async () => {
    const under = await threeIssuesReadAndLeftAlone();
    const { openIssues, project, numbersAsked } = under;
    openIssues.comment(project, 2, "eve", "Me too.");
    await lookTimes(under, 1);
    openIssues.comment(project, 2, "ana", "Maps too.");
    await lookTimes(under, 1);
    expect(numbersAsked()).toEqual([[1, 2, 3], [2]]);
  });

  it("is recorded also by a look that has another issue to read, whose round goes on", async () => {
    const under = await threeIssuesReadAndLeftAlone();
    const { openIssues, project, app, asked, numbersAsked, looks } = under;
    openIssues.comment(project, 1, "eve", "Me too.");
    openIssues.change(project, 2, { title: "Sell maps" });
    app.world.onPropose = () => ({ kind: "failed", why: "It broke." });
    await lookTimes(under, 2);
    expect(listUnchanged(await looks())).toHaveLength(1);
    expect(numbersAsked().slice(1)).toEqual([[2], [2]]);
    const [, first, second] = asked().map(({ run }) => run.id);
    expect(second).toBe(first?.replace(/-1$/, "-2"));
  });
});

describe("a round whose first run its runtime holds until an instant", () => {
  it("asks the forge nothing until then, and then a new round asks", async () => {
    const under = issuesUnderReading({ issues: 2 });
    const { app, clock, openIssues, asked, answerWith, read } = under;
    const until = InstantSchema.parse(clock.now() + MS_PER_DAY / 24);
    app.world.onPropose = () => ({ kind: "postponed", why: "Out of quota.", until });
    const held = { problems: ["The open issues were not read. Out of quota."] };
    expect(await read()).toEqual(held);
    const listed = openIssues.timesListed;
    await lookTimes(under, 11);
    expect(await read()).toEqual(held);
    expect([openIssues.timesListed, openIssues.commentsAskedOf]).toEqual([listed, [1, 2]]);
    expect(asked()).toHaveLength(1);

    answerWith({ 1: worthDoing(), 2: worthDoing() });
    clock.advance(LOOK_MS);
    expect(await read()).toEqual({ problems: [] });
    expect(asked().map(({ run }) => run.id)).toEqual([
      expect.stringMatching(/^propose-issues-\d+-1$/),
      `propose-issues-${until}-1`,
    ]);
  });

  it("waits for the first of its two models that is free again, when both are held", async () => {
    const own = { runtime: "fake", model: "the-reader" };
    const whileHeld = { runtime: "fake", model: "the-stand-in" };
    const routes = { ...TEST_POLICY.routes, propose: { ...own, whileHeld } };
    const under = issuesUnderReading({ issues: 1, policy: PolicySchema.parse({ ...TEST_POLICY, routes }) });
    const { app, clock, asked, answerWith, read, looks } = under;
    const until = InstantSchema.parse(clock.now() + LOOK_MS);
    const later = InstantSchema.parse(until + LOOK_MS);
    app.world.onPropose = ({ route: { model } }) =>
      model === own.model
        ? { kind: "postponed", why: "Out of quota.", until, model }
        : { kind: "postponed", why: "Out of quota.", until: later, ...whileHeld };
    await read();
    expect(asked().map(({ route }) => route.model)).toEqual([own.model, whileHeld.model]);
    expect((await looks()).at(-1)?.issues).toMatchObject({ kind: "put_off", until });

    answerWith({ 1: worthDoing() });
    clock.advance(LOOK_MS);
    expect(await read()).toEqual({ problems: [] });
    expect(asked().at(-1)?.route.model).toBe(own.model);
  });
});
