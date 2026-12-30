import { MS_PER_DAY } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { sequentialIds } from "../../testing/clocks.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import {
  BOOKS_FILE,
  type IssuesUnderReading,
  issuesUnderReading,
  pointShown,
  projectWhoseIssuesAreRead,
  proofInTest,
  readUntilNoneIsDue,
  TEST_OF_BOOKS,
  tooLarge,
  workLeft,
  worthDoing,
} from "../../testing/readings-of-issues.ts";
import { DAYS_BEFORE_READ_AGAIN, hasLabelOfProject } from "../issues-due.ts";
import { readOpenIssues } from "../issues-reading.ts";

const WAIT_MS = DAYS_BEFORE_READ_AGAIN * MS_PER_DAY;
const PROJECT_THAT_DOES_NOT_ASK = projectWhoseIssuesAreRead(null);
const BY_FILE = { kind: "out_of_date", changed: "So.", proof: { kind: "file", ...proofInTest() } };

describe("the issues that are read first", () => {
  it("are the ones with no answer, the oldest first, five in a run", async () => {
    const under = issuesUnderReading({ issues: 7 });
    under.openIssues.comment(under.project, 1, "ana", "Still so.");
    expect(await readUntilNoneIsDue(under)).toBe(2);
    expect(under.numbersAsked()).toEqual([
      [1, 2, 3, 4, 5],
      [6, 7],
    ]);
  });

  it("are asked their comments alone, and not every open one", async () => {
    const { read, openIssues } = issuesUnderReading({ issues: 7 });
    await read();
    expect(openIssues.commentsAskedOf).toEqual([1, 2, 3, 4, 5]);
    expect(openIssues.timesListed).toBe(1);
  });

  it("come before the ones whose answer is out of date, of which the one read longest ago comes first", async () => {
    const under = issuesUnderReading({ issues: 6 });
    await readUntilNoneIsDue(under);
    const { openIssues, project, numbersAsked } = under;
    for (const changed of [6, 2, 1]) openIssues.change(project, changed, { title: `Another ${changed}` });
    openIssues.open(project);
    openIssues.open(project);
    await under.read();
    expect(numbersAsked().at(-1)).toEqual([7, 8, 1, 2, 6]);
  });
});

describe("the issues that carry the label of the project", () => {
  const nameLabel = ({ openIssues, project }: IssuesUnderReading, issue: number, label = "boros") =>
    openIssues.change(project, issue, { labels: ["later", label] });

  it("are read before the others, in letters of any case", async () => {
    const under = issuesUnderReading({ issues: 7 });
    nameLabel(under, 7);
    nameLabel(under, 6, "BOROS");
    nameLabel(under, 2, "boros-later");
    expect(await readUntilNoneIsDue(under)).toBe(2);
    expect(under.openIssues.commentsAskedOf).toEqual([6, 7, 1, 2, 3, 4, 5]);
  });

  it("are read again before the others are read once, so that a label is all that an issue needs", async () => {
    const under = issuesUnderReading({ issues: 3, read: { perDay: 4 } });
    await under.read();
    const { openIssues, project, clock } = under;
    clock.advance(1);
    openIssues.open(project);
    nameLabel(under, 3);
    await under.read();
    expect(under.numbersAsked().at(-1)).toEqual([3]);
  });

  it("are each asked about once in a run that has room for the others too", async () => {
    const under = issuesUnderReading({ issues: 2 });
    nameLabel(under, 1);
    await under.read();
    expect(under.openIssues.commentsAskedOf).toEqual([1, 2]);
  });

  it("are none in a project that names no label", async () => {
    const { openIssues, project } = issuesUnderReading({ issues: 1 });
    const [issue] = (await openIssues.listOpenIssues(project)).issues;
    expect(issue && hasLabelOfProject(TEST_PROJECT, { ...issue, labels: ["boros"] })).toBe(false);
  });

  it("leave to the others only what is left of the run", async () => {
    const under = issuesUnderReading({ issues: 8 });
    for (const issue of [4, 5, 6, 8]) nameLabel(under, issue);
    await under.read();
    expect(under.openIssues.commentsAskedOf).toEqual([4, 5, 6, 8, 1]);
  });
});

describe("the limit of the issues of a day", () => {
  it("ends the runs of the day, also for a boros that starts again, and a day later they go on", async () => {
    const under = issuesUnderReading({ issues: 12, read: { perDay: 7 } });
    const { app, clock, project, openIssues, numbersAsked } = under;
    expect(await readUntilNoneIsDue(under)).toBe(2);
    expect(numbersAsked().map((numbers) => numbers.length)).toEqual([5, 2]);

    const { store, world } = app;
    const ids = sequentialIds("second");
    const again = testApplication({ store, world, project, clock, openIssues, ids });
    const listed = openIssues.timesListed;
    expect(await readOpenIssues(again, project)).toEqual({ problems: [] });
    expect(numbersAsked()).toHaveLength(2);
    expect(openIssues.timesListed).toBe(listed);

    clock.advance(MS_PER_DAY - clock.now() + Number((await under.looks()).at(1)?.recordedAt) - 1);
    await readOpenIssues(again, project);
    expect(numbersAsked()).toHaveLength(2);
    clock.advance(1);
    await readOpenIssues(again, project);
    expect(numbersAsked().slice(2)).toEqual([[8, 9, 10, 11, 12]]);
  });

  it("counts what the reader said nothing of as read", async () => {
    const under = issuesUnderReading({ issues: 3, read: { perDay: 1 } });
    expect(await under.read()).toEqual({
      problems: ["What was said of the issue #1 was dropped: the reader said nothing of it"],
    });
    under.clock.advance(1);
    expect(await under.read()).toEqual({ problems: [] });
    expect(under.numbersAsked()).toEqual([[1]]);
  });

  it("reads nothing for a project whose file does not ask for it, and asks nobody", async () => {
    const { app, openIssues, asked } = issuesUnderReading({ issues: 1 });
    expect(await readOpenIssues(app, PROJECT_THAT_DOES_NOT_ASK)).toEqual({ problems: [] });
    expect(await readOpenIssues(app, TEST_PROJECT)).toEqual({ problems: [] });
    expect(openIssues.timesListed).toBe(0);
    expect(asked()).toEqual([]);
  });
});

describe("an answer that is out of date", () => {
  async function readOnce(answerAt: (trunk: string) => unknown): Promise<IssuesUnderReading> {
    const under = issuesUnderReading({ issues: 1 });
    under.openIssues.change(under.project, 1, { labels: ["model", "later"] });
    under.answerWith({ 1: answerAt(under.app.world.trunk) });
    expect(await under.read()).toEqual({ problems: [] });
    under.clock.advance(1);
    return under;
  }
  const isReadAgain = async (under: IssuesUnderReading): Promise<boolean> => {
    const before = under.asked().length;
    await under.read();
    return under.asked().length > before;
  };
  const done = (commit: string) => ({ kind: "done", commit, points: [pointShown()] });

  it.each<[string, (under: IssuesUnderReading) => void]>([
    ["its title changed", ({ openIssues, project }) => openIssues.change(project, 1, { title: "Another" })],
    ["its text changed", ({ openIssues, project }) => openIssues.change(project, 1, { text: "Another" })],
    ["a label was added", ({ openIssues, project }) => openIssues.change(project, 1, { labels: ["model"] })],
    [
      "one of its people wrote a comment",
      ({ openIssues, project }) => openIssues.comment(project, 1, "ana", "No."),
    ],
  ])("is read again at once when %s, whatever it says", async (_why, act) => {
    const under = await readOnce(done);
    expect(await isReadAgain(under)).toBe(false);
    act(under);
    expect(await isReadAgain(under)).toBe(true);
  });

  it.each<[string, (under: IssuesUnderReading) => void]>([
    [
      "somebody else wrote a comment",
      ({ openIssues, project }) => openIssues.comment(project, 1, "eve", "No."),
    ],
    [
      "its labels are in another order",
      ({ openIssues, project }) => openIssues.change(project, 1, { labels: ["later", "model"] }),
    ],
  ])("is not one after which %s", async (_why, act) => {
    const under = await readOnce(() => worthDoing());
    act(under);
    expect(await isReadAgain(under)).toBe(false);
  });

  it.each<[string, (trunk: string) => unknown, string]>([
    ["a file that the work would touch", () => worthDoing(), BOOKS_FILE],
    [
      "a file that the work would make",
      () => worthDoing({ files: [{ path: "src/maps.ts", isNew: true }] }),
      "src/maps.ts",
    ],
    [
      "the proof of what is partly done",
      (commit) => ({ ...done(commit), kind: "partly_done", missing: ["Maps."], left: workLeft() }),
      TEST_OF_BOOKS,
    ],
    [
      "a file that the work that is left would touch",
      (commit) => ({ ...done(commit), kind: "partly_done", missing: ["Maps."], left: workLeft() }),
      BOOKS_FILE,
    ],
    ["a file that the work of its parts would touch", () => tooLarge({ left: workLeft() }), BOOKS_FILE],
    [
      "the proof of a flaw of security",
      () => worthDoing({ work: "security_flaw", flaw: proofInTest() }),
      TEST_OF_BOOKS,
    ],
    ["the proof that it is out of date", () => BY_FILE, TEST_OF_BOOKS],
    [
      "one of the two files that the work would touch",
      () => worthDoing({ files: [BOOKS_FILE, TEST_OF_BOOKS].map((path) => ({ path, isNew: false })) }),
      BOOKS_FILE,
    ],
  ])(
    "is read again seven days later, and no sooner, when the trunk changed %s",
    async (_what, answerAt, path) => {
      const under = await readOnce(answerAt);
      under.app.world.memory.repository.land(path, "// another\n");
      under.clock.advance(WAIT_MS - 2);
      expect(await isReadAgain(under)).toBe(false);
      under.clock.advance(1);
      expect(await isReadAgain(under)).toBe(true);
      expect((await under.looks()).at(-1)?.issues).toMatchObject({ commit: under.app.world.trunk });
    },
  );

  it.each<[string, (trunk: string) => unknown, string]>([
    ["is done, though its proof changed", done, TEST_OF_BOOKS],
    ["rests on other files than the ones that changed", () => worthDoing(), TEST_OF_BOOKS],
    ["rests on a commit", (commit) => ({ ...BY_FILE, proof: { kind: "commit", commit } }), BOOKS_FILE],
    [
      "rests on no file",
      () => ({
        kind: "needs_decision",
        question: "Which?",
        choices: ["Books", "Maps"],
        wouldChoose: "Books",
      }),
      BOOKS_FILE,
    ],
  ])("is not one that %s, however long ago it was read", async (_what, answerAt, path) => {
    const under = await readOnce(answerAt);
    under.app.world.memory.repository.land(path, "// another\n");
    under.clock.advance(2 * WAIT_MS);
    expect(await under.read()).toEqual({ problems: [] });
    expect(under.asked()).toHaveLength(1);
  });

  it("is one of an issue that is not known, seven days later, though nothing changed", async () => {
    const under = issuesUnderReading({ issues: 1 });
    await under.read();
    under.clock.advance(WAIT_MS - 1);
    expect(await isReadAgain(under)).toBe(false);
    under.clock.advance(1);
    expect(await isReadAgain(under)).toBe(true);
  });
});
