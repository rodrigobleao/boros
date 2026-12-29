import { CommitIdSchema, EffectIdSchema, InstantSchema, MS_PER_DAY, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { IssueAnswer } from "../../reports/issue-answer.ts";
import type { Look } from "../../reports/look.ts";
import { TEST_PROJECT } from "../../testing/fakes.ts";
import {
  BOOKS_FILE,
  type IssuesUnderReading,
  issuesUnderReading,
  pointShown,
  projectWhoseIssuesAreRead,
  START_OF_READINGS,
  worthDoing,
} from "../../testing/readings-of-issues.ts";
import { DAYS_BEFORE_READ_AGAIN } from "../issues-due.ts";
import { DAYS_OF_READINGS_COUNTED, IssuesFoundSchema, tellWhatIssuesCameTo } from "../issues-found.ts";

const WEEK_MS = DAYS_BEFORE_READ_AGAIN * MS_PER_DAY;
const QUESTION = { kind: "needs_decision", question: "Which?", choices: ["A", "B"], wouldChoose: "A" };

const found = ({ app, project }: IssuesUnderReading) => tellWhatIssuesCameTo(app, project);

async function statesFound(under: IssuesUnderReading) {
  return (await found(under)).issues.map(({ number, answer, state }) => [number, answer.kind, state]);
}

async function threeIssuesRead(): Promise<IssuesUnderReading> {
  const under = issuesUnderReading({ issues: 3 });
  const commit = under.app.world.trunk;
  under.answerWith({
    1: worthDoing(),
    2: { kind: "done", commit, points: [pointShown()] },
    3: { kind: "same_as", issue: 9 },
  });
  await under.read();
  return under;
}

const NOTHING_COMPARED = [
  [2, "done", "not_compared"],
  [1, "worth_doing", "not_compared"],
  [3, "not_known", "not_compared"],
];

describe("what is told of the open issues of a project", () => {
  it("counts the ones that are open, the answers that stand and the ones that wait, an answer that was dropped among these", async () => {
    const under = await threeIssuesRead();
    under.openIssues.open(under.project);
    const { forge } = await found(under);
    expect(forge).toEqual({ kind: "compared", open: 4, isWhole: true, standing: 2, waiting: 2 });
    expect(await statesFound(under)).toEqual([
      [2, "done", "stands"],
      [1, "worth_doing", "stands"],
      [3, "not_known", "waits"],
    ]);
  });

  it("holds every field of an answer, with the commit that was read and when, and not the mark that boros compares it by", async () => {
    const under = issuesUnderReading();
    const page = "https://github.com/acme/shop/issues/1";
    under.openIssues.open(under.project, { page, title: "Sell books" });
    const suggestion = { better: "Sell maps.", why: "They sell." };
    under.app.world.onPropose = () => ({ issues: [{ number: 1, answer: QUESTION, suggestion }] });
    await under.read();
    const { issues } = await found(under);
    expect(issues).toEqual([
      {
        number: 1,
        title: "Sell books",
        page,
        changedAt: 1,
        answer: QUESTION,
        suggestion,
        commit: under.app.world.trunk,
        readAt: START_OF_READINGS,
        state: "stands",
      },
    ]);
  });

  it("is what its schema promises, also once it was written as JSON", async () => {
    const whole = await found(await threeIssuesRead());
    expect(IssuesFoundSchema.parse(JSON.parse(JSON.stringify(whole)))).toEqual(whole);
  });

  it("asks no agent, records nothing and opens nothing", async () => {
    const under = await threeIssuesRead();
    const looks = await under.looks();
    await found(under);
    expect(under.asked()).toHaveLength(1);
    expect(await under.looks()).toEqual(looks);
    expect(await under.app.store.transaction((tx) => tx.streams())).toEqual([]);
  });

  it("leaves out an issue that was closed since", async () => {
    const under = await threeIssuesRead();
    under.openIssues.close(under.project, 1);
    const { forge } = await found(under);
    expect(forge).toMatchObject({ open: 2, standing: 1, waiting: 1 });
    expect((await statesFound(under)).map(([number]) => number)).toEqual([2, 3]);
  });

  it("says that the list was cut short", async () => {
    const under = await threeIssuesRead();
    under.openIssues.mostListed = 1;
    expect((await found(under)).forge).toMatchObject({ kind: "compared", open: 1, isWhole: false });
  });
});

describe("the order in which the issues are told", () => {
  it("is by what the owner is asked first, and then the lowest number", async () => {
    const under = issuesUnderReading({ issues: 9 });
    const commit = CommitIdSchema.parse("a".repeat(40));
    const proof = { file: BOOKS_FILE, quote: "export const price" };
    const points = [{ point: "Books.", proof }];
    const parts = ["Books", "Maps"].map((title) => ({ title, trueWhenDone: "So." }));
    const answers: IssueAnswer[] = [
      { kind: "not_known", why: "So." },
      {
        kind: "worth_doing",
        work: "defect",
        worth: "So.",
        trouble: { kind: "no_case", costOfOneCase: "So." },
        comesAfter: [],
        files: [],
        size: "small",
        request: "So.",
      },
      { kind: "too_large", parts },
      { kind: "partly_done", commit, points, missing: ["Maps."] },
      { kind: "out_of_date", changed: "So.", proof: { kind: "commit", commit } },
      { kind: "same_as", issue: 1 },
      { kind: "done", commit, points },
      { kind: "needs_decision", question: "Which?", choices: ["A", "B"], wouldChoose: "A" },
      { kind: "not_known", why: "So." },
    ];
    const issues = answers.map((answer, index) => {
      const number = index + 1;
      return { number, title: "Sell", changedAt: InstantSchema.parse(number), digest: "none", answer };
    });
    const { organization, id } = under.project;
    const look: Look = {
      run: EffectIdSchema.parse("propose-issues-5-1"),
      organization,
      project: id,
      recordedAt: under.clock.now(),
      usage: NO_USAGE,
      ending: "answered",
      opened: [],
      issues: { kind: "read", round: "issues-5", commit, issues: issues.toReversed() },
    };
    await under.app.store.transaction((tx) => tx.recordLook(look));
    expect((await statesFound(under)).map(([number, kind]) => [number, kind])).toEqual([
      [8, "needs_decision"],
      [7, "done"],
      [6, "same_as"],
      [5, "out_of_date"],
      [4, "partly_done"],
      [3, "too_large"],
      [2, "worth_doing"],
      [1, "not_known"],
      [9, "not_known"],
    ]);
  });
});

describe("an answer that no longer stands", () => {
  it("is one of an issue whose text changed, and not of one on which a stranger commented", async () => {
    const under = await threeIssuesRead();
    under.openIssues.change(under.project, 1, { text: "Sell books and maps." });
    under.openIssues.comment(under.project, 2, "eve", "No.");
    expect((await found(under)).forge).toMatchObject({ standing: 1, waiting: 2 });
    expect(await statesFound(under)).toEqual([
      [2, "done", "stands"],
      [1, "worth_doing", "waits"],
      [3, "not_known", "waits"],
    ]);
  });

  it("is one that rests on a file that the trunk changed, once it is old enough to be read again", async () => {
    const under = await threeIssuesRead();
    under.app.world.memory.repository.land(BOOKS_FILE, "export const price = 13;\n");
    under.clock.advance(WEEK_MS - 1);
    expect((await statesFound(under))[1]).toEqual([1, "worth_doing", "stands"]);
    under.clock.advance(1);
    expect((await statesFound(under))[1]).toEqual([1, "worth_doing", "waits"]);
  });

  it("asks the trunk nothing while every answer is too new for it to matter, and then reads its head once", async () => {
    const under = issuesUnderReading({ issues: 2 });
    under.answerWith({ 1: worthDoing() });
    await under.read();
    under.app.world.memory.repository.land("src/maps.ts", "export const maps = 1;\n");
    under.openIssues.change(under.project, 2, { text: "Sell books and maps." });
    under.answerWith({ 2: worthDoing() });
    under.clock.advance(1);
    await under.read();
    let headsRead = 0;
    const { trunkHead } = under.app.world;
    under.app.world.trunkHead = () => {
      headsRead += 1;
      return trunkHead();
    };
    await found(under);
    expect(headsRead).toBe(0);
    under.clock.advance(WEEK_MS);
    expect((await found(under)).forge).toMatchObject({ standing: 2 });
    expect(headsRead).toBe(1);
  });
});

describe("the issues of a project that the forge says nothing of", () => {
  it("are told with their answers and why the list could not be read, the closed ones among them", async () => {
    const under = await threeIssuesRead();
    under.openIssues.close(under.project, 1);
    under.openIssues.onList = () => {
      throw new Error("GitHub is away.");
    };
    expect((await found(under)).forge).toEqual({ kind: "not_read", why: "GitHub is away." });
    expect(await statesFound(under)).toEqual(NOTHING_COMPARED);
  });

  it("are told of those that are open alone when only what changed since could not be read", async () => {
    const under = await threeIssuesRead();
    under.openIssues.close(under.project, 2);
    under.openIssues.change(under.project, 1, { text: "Another" });
    under.openIssues.onComments = () => {
      throw new Error("GitHub is away.");
    };
    const forge = { kind: "not_compared", open: 2, isWhole: true, why: "GitHub is away." };
    expect((await found(under)).forge).toEqual(forge);
    expect(await statesFound(under)).toEqual([NOTHING_COMPARED[1], NOTHING_COMPARED[2]]);
  });

  it("are not asked of it at all for a project that names no issues", async () => {
    const { app } = issuesUnderReading();
    const consumed = { days: DAYS_OF_READINGS_COUNTED, runs: 0, usage: NO_USAGE };
    const nothing = { forge: { kind: "not_asked" }, consumed, issues: [] };
    expect(await tellWhatIssuesCameTo(app, TEST_PROJECT)).toEqual(nothing);
  });

  it("are not asked of it at all when the file of the project does not ask for it", async () => {
    const under = await threeIssuesRead();
    const listed = under.openIssues.timesListed;
    const silent = { ...under, project: projectWhoseIssuesAreRead(null) };
    expect((await found(silent)).forge).toEqual({ kind: "not_asked" });
    expect(await statesFound(silent)).toEqual(NOTHING_COMPARED);
    expect(under.openIssues.timesListed).toBe(listed);
    expect(under.openIssues.commentsAskedOf).toEqual([1, 2, 3]);
  });
});

describe("what the readings of issues consumed", () => {
  async function recordRunAt(under: IssuesUnderReading, run: string, recordedAt: number): Promise<void> {
    const { organization, id } = under.project;
    const usage = { ...NO_USAGE, turns: 3 };
    const look: Look = {
      run: EffectIdSchema.parse(run),
      organization,
      project: id,
      recordedAt: InstantSchema.parse(recordedAt),
      usage,
      ending: "failed",
      opened: [],
    };
    await under.app.store.transaction((tx) => tx.recordLook(look));
  }

  it("is counted over the last seven days, both ends included, from every run that was asked and no other look", async () => {
    const under = issuesUnderReading({ issues: 1 });
    const oldest = under.clock.now() - DAYS_OF_READINGS_COUNTED * MS_PER_DAY;
    await recordRunAt(under, "propose-issues-1-1", oldest - 1);
    await recordRunAt(under, "propose-issues-2-1", oldest);
    await recordRunAt(under, "propose-2000-1", under.clock.now());
    expect((await found(under)).consumed).toEqual({ days: 7, runs: 1, usage: { ...NO_USAGE, turns: 3 } });
    await under.read();
    const { consumed } = await found(under);
    expect(consumed.runs).toBe(2);
    expect(consumed.usage.turns).toBe(3 + under.app.world.usage.turns);
  });
});
