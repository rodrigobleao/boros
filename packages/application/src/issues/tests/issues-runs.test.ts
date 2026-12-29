import { EffectIdSchema, InstantSchema, MS_PER_MINUTE, NO_USAGE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stopStrays } from "../../agent/work.ts";
import type { Look } from "../../reports/look.ts";
import { looksCounted } from "../../reports/look.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, type Death, everyDeath, mortal } from "../../testing/deaths.ts";
import { FakeDisk } from "../../testing/disk.ts";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import {
  BOOKS_FILE,
  issuesUnderReading,
  pointShown,
  projectWhoseIssuesAreRead,
  START_OF_READINGS,
  worthDoing,
} from "../../testing/readings-of-issues.ts";
import { readOpenIssues } from "../issues-reading.ts";

const BROKE = { kind: "failed", why: "It broke." };
const NOT_READ = { problems: ["The open issues were not read. It broke."] };
const ROUND = `issues-${START_OF_READINGS}`;
const TOO_LARGE = {
  kind: "too_large",
  parts: ["Books", "Maps"].map((title) => ({ title, trueWhenDone: `${title} are sold.` })),
};

describe("a reading of issues that went well", () => {
  it("is one record of the run, with what it consumed, beside one of what was asked, and changes nothing else", async () => {
    const { app, answerWith, read, looks } = issuesUnderReading({ issues: 1 });
    answerWith({ 1: TOO_LARGE });
    expect(await read()).toEqual({ problems: [] });
    const recorded = await looks();
    expect(recorded.map(({ run, usage, opened, issues }) => [run, usage, opened, issues?.kind])).toEqual([
      [`propose-${ROUND}-asked`, NO_USAGE, [], "asked"],
      [`propose-${ROUND}-1`, app.world.usage, [], "read"],
    ]);
    expect(looksCounted(recorded, () => true)).toEqual({ runs: 1, askedForWork: 0, usage: app.world.usage });
    expect(app.world.log).toEqual([`propose propose-${ROUND}-1`]);
    expect(await app.store.transaction((tx) => tx.streams())).toEqual([]);
    expect(app.world.notices).toEqual([]);
  });
});

describe("a reading of issues that cannot be taken", () => {
  it.each(["onList", "onComments"] as const)(
    "records nothing and is told when what is open could not be read: %s",
    async (reading) => {
      const { openIssues, read, asked, looks } = issuesUnderReading({ issues: 1 });
      openIssues[reading] = () => {
        throw new Error("GitHub is away.");
      };
      expect(await read()).toEqual({ problems: ["The open issues were not read. GitHub is away."] });
      expect(await looks()).toEqual([]);
      expect(asked()).toEqual([]);
      openIssues[reading] = () => {};
      await read();
      expect(asked()).toHaveLength(1);
    },
  );

  it("waits while the disk is short", async () => {
    const { app, project, asked } = issuesUnderReading({ issues: 1 });
    const disk = new FakeDisk();
    disk.free = 0;
    expect(await readOpenIssues({ ...app, disk }, project)).toEqual({ problems: [] });
    expect(asked()).toEqual([]);
    await readOpenIssues(app, project);
    expect(asked()).toHaveLength(1);
  });

  it("tells that the list was cut short, also when none of the listed ones is due", async () => {
    const { openIssues, read, clock, answerWith, numbersAsked } = issuesUnderReading({ issues: 2 });
    openIssues.mostListed = 1;
    answerWith({ 1: TOO_LARGE });
    const cut =
      "The project has more open issues than boros lists: 1 issue can be read, and the newer ones wait until some of these are closed.";
    expect(await read()).toEqual({ problems: [cut] });
    clock.advance(1);
    expect(await read()).toEqual({ problems: [cut] });
    expect(numbersAsked()).toEqual([[1]]);
  });
});

describe("a reader of issues that gives no answer", () => {
  it.each(["failed", "invalid_request"])(
    "is asked once more, and its issues then count as read and are not known: %s",
    async (kind) => {
      const { app, read, asked, looks, answerOf, clock, openIssues, project } = issuesUnderReading({
        issues: 2,
      });
      app.world.onPropose = () => ({ ...BROKE, kind });
      expect(await read()).toEqual(NOT_READ);
      expect((await looks()).map(({ ending, usage }) => [ending, usage])).toEqual([
        ["answered", NO_USAGE],
        ["failed", app.world.usage],
      ]);
      expect(await answerOf(1)).toBeUndefined();
      openIssues.open(project);
      clock.advance(1);
      expect(await read()).toEqual(NOT_READ);
      expect(asked().map(({ run }) => run.id)).toEqual([`propose-${ROUND}-1`, `propose-${ROUND}-2`]);
      expect((await looks()).map(({ ending, issues }) => [ending, issues?.kind])).toEqual([
        ["answered", "asked"],
        ["failed", undefined],
        ["failed", "read"],
      ]);
      const why = "its reader gave no answer. It broke.";
      for (const issue of [1, 2]) expect((await answerOf(issue))?.answer).toEqual({ kind: "not_known", why });
      clock.advance(1);
      await read();
      expect(asked()).toHaveLength(3);
      expect(asked().at(-1)?.brief.opening).toContain("Answer with one entry for each of these issues: #3.");
    },
  );

  it("is asked again in its own round, whatever the looks before it, also past the limit of the day", async () => {
    const { app, read, asked, clock, openIssues, project } = issuesUnderReading({ issues: 1 });
    await read();
    openIssues.open(project);
    clock.advance(1);
    app.world.onPropose = () => BROKE;
    expect(await read()).toEqual(NOT_READ);
    const ofDays = { run: EffectIdSchema.parse("propose-7-1"), usage: NO_USAGE, ending: "answered" } as const;
    const { organization, id } = project;
    const look: Look = { ...ofDays, organization, project: id, recordedAt: app.clock.now(), opened: [] };
    await app.store.transaction((tx) => tx.recordLook(look));
    clock.advance(1);
    await readOpenIssues(app, projectWhoseIssuesAreRead({ perDay: 1 }));
    const second = `propose-issues-${START_OF_READINGS + 1}`;
    expect(asked().map(({ run }) => run.id)).toEqual([`propose-${ROUND}-1`, `${second}-1`, `${second}-2`]);
  });

  it("is told in the first words of what went wrong", async () => {
    const long = "x".repeat(600);
    const problems = [`The open issues were not read. ${"x".repeat(494)} [cut]`];
    const { app, read, openIssues } = issuesUnderReading({ issues: 1 });
    app.world.onPropose = () => ({ ...BROKE, why: long });
    expect(await read()).toEqual({ problems });
    openIssues.onList = () => {
      throw new Error(long);
    };
    expect(await read()).toEqual({ problems });
  });

  it.each<[string, object, RegExp]>([
    [
      "something else",
      { findings: [] },
      /^The reader ended without the answers that were asked\. What was wrong: issues \(/,
    ],
    [
      "an entry that names no issue",
      { issues: [{ answer: TOO_LARGE }] },
      /^The reader ended without the answers that were asked\. What was wrong: issues\.0\.number \(/,
    ],
  ])("leaves its issues not known when it answers %s", async (_what, answered, why) => {
    const { app, read, asked, answerOf } = issuesUnderReading({ issues: 1 });
    app.world.onPropose = () => answered;
    const { problems } = await read();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(why);
    expect((await answerOf(1))?.answer).toEqual({ kind: "not_known", why: problems[0] });
    await read();
    expect(asked()).toHaveLength(1);
  });

  it("is waited for when its runtime put it off, and its issues count as read by nobody", async () => {
    const retryMinutes = 20;
    const policy = PolicySchema.parse({ ...TEST_POLICY, quota: { ...TEST_POLICY.quota, retryMinutes } });
    const { app, read, asked, clock, answerOf, answerWith } = issuesUnderReading({ issues: 1, policy });
    const held = { problems: ["The open issues were not read. Out of quota."] };
    app.world.onPropose = () => ({ kind: "postponed", why: "Out of quota." });
    expect(await read()).toEqual(held);
    expect(await read()).toEqual(held);
    expect(asked()).toHaveLength(2);

    answerWith({ 1: TOO_LARGE });
    clock.advance(retryMinutes * MS_PER_MINUTE - 1);
    expect(await read()).toEqual(held);
    expect(asked()).toHaveLength(2);
    expect(await answerOf(1)).toBeUndefined();
    clock.advance(1);
    expect(await read()).toEqual({ problems: [] });
    expect((await answerOf(1))?.answer).toEqual(TOO_LARGE);
  });

  it("is waited for until the instant that its runtime names, also after a round that went well", async () => {
    const under = issuesUnderReading({ issues: 1 });
    const { app, read, asked, looks, clock, answerWith, openIssues, project } = under;
    answerWith({ 1: TOO_LARGE });
    await read();
    openIssues.open(project);
    clock.advance(1);
    app.world.onPropose = () => BROKE;
    expect(await read()).toEqual(NOT_READ);
    const until = InstantSchema.parse(clock.now() + 3 * MS_PER_MINUTE);
    app.world.onPropose = () => ({ kind: "postponed", why: "Out of quota.", until });
    await read();
    expect((await looks()).at(-1)?.issues).toMatchObject({ kind: "put_off", until });
    const runs = asked().length;
    answerWith({ 2: TOO_LARGE });
    clock.advance(3 * MS_PER_MINUTE - 1);
    expect(await read()).toEqual({ problems: ["The open issues were not read. Out of quota."] });
    expect(asked()).toHaveLength(runs);
    clock.advance(1);
    expect(await read()).toEqual({ problems: [] });
    expect(asked()).toHaveLength(runs + 1);
  });
});

describe("the process dying while issues are read", () => {
  const LISTED = 1;
  const TRUNK_READ = 1;
  const COMMENTS_READ = 2;
  const RUN = 1;
  const PROOFS_LOOKED_FOR = 3;
  const CALLS = LISTED + TRUNK_READ + COMMENTS_READ + RUN + PROOFS_LOOKED_FOR;

  function twoIssuesAnswered() {
    const under = issuesUnderReading({ issues: 2 });
    const commit = under.app.world.trunk;
    under.answerWith({ 1: { kind: "done", commit, points: [pointShown()] }, 2: worthDoing() });
    return under;
  }

  it("dies at every call that it makes outside", async () => {
    const { app, project } = twoIssuesAnswered();
    expect(await callsIn(app, (living) => readOpenIssues(living, project))).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: the next boros reads the issues once, from one run",
    async (death: Death) => {
      const under = twoIssuesAnswered();
      const { app, project, clock, openIssues, asked, numbersAsked, looks, answerOf } = under;
      const dying = mortal(app, death);
      await Promise.race([readOpenIssues(dying.app, project), dying.died]);
      await dying.atRest();

      const wasAsked = asked()[0]?.brief.opening.match(/the commit ([0-9a-f]{40})/)?.[1];
      app.world.memory.repository.land(BOOKS_FILE, "export const price = 13;\n");
      openIssues.open(project);
      clock.advance(MS_PER_MINUTE);
      const { store, world } = app;
      const ids = sequentialIds("second");
      const survivor = testApplication({ store, world, project, clock, openIssues, ids });
      expect(await stopStrays(survivor)).toBe(0);
      const answered = (await looks()).some(({ issues }) => issues?.kind === "read");
      if (!answered) await readOpenIssues(survivor, project);

      expect(asked()).toHaveLength(1);
      const read = (await looks()).flatMap(({ issues }) => (issues?.kind === "read" ? [issues] : []));
      expect(read).toHaveLength(1);
      if (death.atCall > LISTED + TRUNK_READ + COMMENTS_READ) expect(numbersAsked()).toEqual([[1, 2]]);
      if (wasAsked !== undefined) expect(read[0]?.commit).toBe(wasAsked);
      expect(asked()[0]?.brief.opening).toContain(`the commit ${read[0]?.commit}`);
      expect((await answerOf(1))?.answer.kind).toBe("done");
      expect((await answerOf(2))?.answer.kind).toBe("worth_doing");
    },
  );
});
