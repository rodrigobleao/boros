import { EffectIdSchema, ID_MAX_CHARS, MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { listWhatWaitsForOwner } from "../../notifications/waiting-for-owner.ts";
import { recordLookWithoutRun } from "../../rounds/rounds-of-asking.ts";
import { derivedIdsOfLength } from "../../testing/clocks.ts";
import { TEST_POLICY } from "../../testing/fakes.ts";
import {
  type IssuesUnderReading,
  issuesUnderReading,
  START_OF_READINGS,
  worthDoing,
} from "../../testing/readings-of-issues.ts";

const DECISION = { kind: "needs_decision", question: "Which?", choices: ["A", "B"], wouldChoose: "A" };
const NO_PROBLEM = { problems: [] };
const START_OF_NAME = "propose-issues-closed-";
const ROOM_FOR_DERIVED_ID_CHARS = ID_MAX_CHARS - START_OF_NAME.length;
const ID_OF_INSTALLATION_CHARS = 48;

async function decisionsAwaited(issues: number, ids = derivedIdsOfLength(ID_OF_INSTALLATION_CHARS)) {
  const under = issuesUnderReading({ issues, ids });
  const numbers = Array.from({ length: issues }, (_, place) => place + 1);
  under.answerWith(Object.fromEntries(numbers.map((number) => [number, DECISION])));
  expect(await under.read()).toEqual(NO_PROBLEM);
  return under;
}

async function closeAndRead({ openIssues, project, clock, read }: IssuesUnderReading, issue: number) {
  openIssues.close(project, issue);
  clock.advance(MS_PER_MINUTE);
  return read();
}

async function listRecordsOfClosed({ looks }: IssuesUnderReading) {
  return (await looks()).flatMap(({ run, issues }) =>
    issues?.kind === "closed" ? [{ run, closed: issues.issues.map(({ number }) => number) }] : [],
  );
}

describe("the record of closed issues, with ids as long as those of an installation", () => {
  it("is written once, and the round of an issue that waits to be read is opened in the same reading", async () => {
    const under = await decisionsAwaited(1);
    const { openIssues, project, clock, read, answerWith, numbersAsked, looks, answerOf } = under;
    expect(openIssues.open(project)).toBe(2);
    answerWith({ 2: worthDoing() });

    expect(await closeAndRead(under, 1)).toEqual(NO_PROBLEM);
    const records = await listRecordsOfClosed(under);
    expect(records.map(({ closed }) => closed)).toEqual([[1]]);
    expect(numbersAsked()).toEqual([[1], [2]]);
    expect((await looks()).map(({ issues }) => issues?.kind)).toEqual([
      "asked",
      "read",
      "closed",
      "asked",
      "read",
    ]);
    expect((await answerOf(2))?.answer.kind).toBe("worth_doing");

    clock.advance(MS_PER_MINUTE);
    expect(await read()).toEqual(NO_PROBLEM);
    expect(await listRecordsOfClosed(under)).toEqual(records);
  });

  it("is not written again for an issue that another record, under another name, says is closed", async () => {
    const under = await decisionsAwaited(1);
    const { app, project } = under;
    await recordLookWithoutRun(app, project, "issues-closed-by-an-older-boros", {
      issues: { kind: "closed", issues: [{ number: 1 }] },
    });
    const waiting = await app.store.transaction((tx) =>
      listWhatWaitsForOwner(tx, project, { streams: [], policy: TEST_POLICY }),
    );
    expect(waiting).toEqual([]);

    expect(await closeAndRead(under, 1)).toEqual(NO_PROBLEM);
    expect(await listRecordsOfClosed(under)).toEqual([
      { run: "propose-issues-closed-by-an-older-boros", closed: [1] },
    ]);
  });
});

describe("the name of the record of closed issues", () => {
  it.each([
    ["one shorter than the room", ROOM_FOR_DERIVED_ID_CHARS - 1, ROOM_FOR_DERIVED_ID_CHARS - 1],
    ["as long as the room", ROOM_FOR_DERIVED_ID_CHARS, ROOM_FOR_DERIVED_ID_CHARS],
    ["one longer than the room", ROOM_FOR_DERIVED_ID_CHARS + 1, ROOM_FOR_DERIVED_ID_CHARS],
    ["as long as an id may be", ID_MAX_CHARS, ROOM_FOR_DERIVED_ID_CHARS],
  ])("keeps of a derived id %s as much of its start as fits", async (_which, chars, kept) => {
    const ids = derivedIdsOfLength(chars);
    const under = await decisionsAwaited(1, ids);
    expect(await closeAndRead(under, 1)).toEqual(NO_PROBLEM);
    const derived = ids.of(`[[1,${START_OF_READINGS}]]`);
    expect(derived).toHaveLength(chars);
    expect(await listRecordsOfClosed(under)).toEqual([
      { run: `${START_OF_NAME}${derived.slice(0, kept)}`, closed: [1] },
    ]);
  });

  it("is an id for a derived id of any length that an id may have", async () => {
    for (let chars = 1; chars <= ID_MAX_CHARS; chars += 1) {
      const under = await decisionsAwaited(1, derivedIdsOfLength(chars));
      expect(await closeAndRead(under, 1)).toEqual(NO_PROBLEM);
      const names = (await listRecordsOfClosed(under)).map(({ run }) => run);
      expect(names).toEqual([expect.stringMatching(/^propose-issues-closed-./)]);
      expect(names.map((name) => EffectIdSchema.safeParse(name).success)).toEqual([true]);
    }
  });

  describe.each([ID_OF_INSTALLATION_CHARS, ID_MAX_CHARS])("with derived ids of %i characters", (chars) => {
    it("is another one for another set of issues", async () => {
      const under = await decisionsAwaited(2, derivedIdsOfLength(chars));
      for (const issue of [1, 2]) expect(await closeAndRead(under, issue)).toEqual(NO_PROBLEM);
      const records = await listRecordsOfClosed(under);
      expect(records.map(({ closed }) => closed)).toEqual([[1], [2]]);
      expect(new Set(records.map(({ run }) => run)).size).toBe(2);
    });

    it("is another one for the same issue read at another moment", async () => {
      const under = await decisionsAwaited(1, derivedIdsOfLength(chars));
      const { openIssues, project, clock, read } = under;
      await closeAndRead(under, 1);
      expect(openIssues.open(project)).toBe(1);
      clock.advance(MS_PER_MINUTE);
      await read();
      expect(await closeAndRead(under, 1)).toEqual(NO_PROBLEM);
      const records = await listRecordsOfClosed(under);
      expect(records.map(({ closed }) => closed)).toEqual([[1], [1]]);
      expect(new Set(records.map(({ run }) => run)).size).toBe(2);
    });

    it("is the same one for the same issues read at the same moments, so two looks at once leave one record", async () => {
      const under = await decisionsAwaited(2, derivedIdsOfLength(chars));
      const { openIssues, project, clock, read } = under;
      for (const issue of [1, 2]) openIssues.close(project, issue);
      clock.advance(1);
      expect(await Promise.all([read(), read()])).toEqual([NO_PROBLEM, NO_PROBLEM]);
      expect((await listRecordsOfClosed(under)).map(({ closed }) => closed)).toEqual([[1, 2]]);
    });
  });
});
