import {
  CommitIdSchema,
  EffectIdSchema,
  InstantSchema,
  NO_USAGE,
  OrganizationIdSchema,
  ProjectIdSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Awaitable, Origin, WorkStore } from "../ports.ts";
import type { Reading } from "../readings/reading.ts";
import type { Signal } from "../readings/signal.ts";
import type { ResearchOfWeek, WeekReading } from "../readings/week-reading.ts";
import type { IssuesReading } from "../reports/issue-answer.ts";
import type { Look } from "../reports/look.ts";

const acme = OrganizationIdSchema.parse("acme");
const rival = OrganizationIdSchema.parse("rival");
const shop = ProjectIdSchema.parse("shop");
const blog = ProjectIdSchema.parse("blog");
const origin: Origin = { organization: acme, project: shop };

/** A look of the shop of acme, unless it says another origin, that consumed a cost of `cost`. */
function look(run: string, cost: number, originOverrides: Partial<Origin> = {}): Look {
  return {
    run: EffectIdSchema.parse(run),
    ...origin,
    ...originOverrides,
    recordedAt: InstantSchema.parse(cost),
    usage: { ...NO_USAGE, inputTokens: 1_000, costMicroUsd: cost, turns: 3 },
    ending: "answered",
    opened: cost % 2 === 0 ? [] : [StreamIdSchema.parse(`improve-${run}`)],
  };
}

const daysRead = { since: InstantSchema.parse(1), until: InstantSchema.parse(2) };
const books = StreamIdSchema.parse("books");
const signalOfReading: Signal = {
  kind: "refused_test_file",
  streams: { count: 1, named: [books] },
  path: "src/books.test.ts",
};
const QUIET_READING: Reading = { kind: "quiet", ...daysRead, known: 3 };
const READING_WITH_A_FINDING: Reading = {
  kind: "read",
  ...daysRead,
  known: 0,
  signals: [signalOfReading],
  findings: [
    {
      signals: [signalOfReading],
      streams: [books],
      happened: "The work stopped.",
      quote: "The disk is full.",
      cause: "Nobody empties the disk.",
      certainty: "guess",
      belongsTo: "outside",
      mended: { kind: "none" },
      proposal: { change: "The disk is emptied.", size: "small", number: "parks, to 0" },
      mayBeWrong: "The disk may be too small.",
    },
  ],
  unexplained: [signalOfReading],
};

const QUIET_WEEK: WeekReading = { kind: "quiet", ...daysRead };
const WEEK_WITH_A_FINDING: WeekReading = {
  kind: "read",
  ...daysRead,
  streams: 2,
  checks: {
    kind: "told",
    each: [
      { kind: "passed", name: "audit" },
      { kind: "did_not_run", name: "sandbox", why: "no_machine" },
    ],
  },
  wentWorst: [{ stream: books, timesTheMiddle: 2.5, personActs: 1 }],
  wentWell: [{ stream: StreamIdSchema.parse("maps"), timesTheMiddle: 0.5, personActs: 0 }],
  findings: [
    {
      streams: [books],
      happened: "The work stopped twice.",
      quote: "The disk is full.",
      cause: "Nobody empties the disk.",
      certainty: "certain",
      belongsTo: "outside",
      mended: { kind: "stream", stream: books },
      mayBeWrong: "The disk may be too small.",
      knownFrom: InstantSchema.parse(1),
      question: "How do others keep a disk empty?",
    },
  ],
  unexplained: [books],
  trends: [{ number: "parked", went: "worse", was: 0, wasUntil: InstantSchema.parse(1), is: 2 }],
};

const RESEARCH_THAT_ANSWERED: ResearchOfWeek = {
  kind: "answered",
  until: InstantSchema.parse(2),
  pages: [
    {
      question: "How do others keep a disk empty?",
      claim: "They sweep it.",
      quote: "We sweep the disk each night.",
      address: "https://example.com/disks",
    },
  ],
};
const RESEARCH_THAT_FAILED: ResearchOfWeek = {
  kind: "failed",
  until: InstantSchema.parse(2),
  why: "It broke.",
};

const issueAsked = {
  number: 7,
  title: "Sell books",
  page: "https://github.com/acme/shop/issues/7",
  changedAt: InstantSchema.parse(3),
  digest: "the-digest-of-the-issue",
};
const commit = CommitIdSchema.parse("a".repeat(40));
const ISSUES_ASKED: IssuesReading = { kind: "asked", round: "issues-1", commit, issues: [issueAsked] };
const ISSUES_READ: IssuesReading = {
  kind: "read",
  round: "issues-1",
  commit,
  issues: [
    {
      ...issueAsked,
      answer: { kind: "same_as", issue: 8, adds: "The price." },
      suggestion: { better: "Sell maps.", why: "More people ask for them." },
    },
  ],
};
const ISSUES_PUT_OFF: IssuesReading = {
  kind: "put_off",
  round: "issues-2",
  until: InstantSchema.parse(9),
  why: "Out of quota.",
};
const ISSUES_UNCHANGED: IssuesReading = {
  kind: "unchanged",
  issues: [{ number: 7, changedAt: InstantSchema.parse(5) }],
};
const ISSUES_CLOSED: IssuesReading = { kind: "closed", issues: [{ number: 7 }] };

const record = (store: WorkStore, ...looks: Look[]) =>
  store.transaction(async (tx) => {
    for (const each of looks) await tx.recordLook(each);
  });
const looksIn = (store: WorkStore, originOfLooks: Origin = origin) =>
  store.transaction((tx) => tx.looksOf(originOfLooks));

/**
 * What the application relies on to count what the looks at a project consumed. It is part of the
 * suite of the store: `describeWorkStore` runs it for every implementation.
 */
export function describeLooks(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, as the record of the looks at the projects`, () => {
    it("has no look while nothing was recorded", async () => {
      const store = await open();
      expect(await looksIn(store)).toEqual([]);
      await store.close();
    });

    it("gives the looks of a project in the order they were recorded, and only those", async () => {
      const store = await open();
      await record(store, look("propose-30-0-2", 5), look("propose-30-0-1", 2));
      await record(store, look("propose-30-0-1", 7, { project: blog }));
      await record(store, look("propose-30-0-1", 9, { organization: rival }));
      await record(store, look("propose-31-0-1", 1));

      expect(await looksIn(store)).toEqual([
        look("propose-30-0-2", 5),
        look("propose-30-0-1", 2),
        look("propose-31-0-1", 1),
      ]);
      expect(await looksIn(store, { organization: acme, project: blog })).toEqual([
        look("propose-30-0-1", 7, { project: blog }),
      ]);
      expect(await looksIn(store, { organization: rival, project: shop })).toEqual([
        look("propose-30-0-1", 9, { organization: rival }),
      ]);
      await store.close();
    });

    it("gives back whole what a daily reading said, and a look recorded before there was one", async () => {
      const store = await open();
      const quiet = { ...look("propose-31-quiet", 0), reading: QUIET_READING };
      const read = { ...look("propose-32-1", 4), reading: READING_WITH_A_FINDING };
      await record(store, look("propose-30-0-1", 2), quiet, read);
      const looks = await looksIn(store);
      expect(looks).toEqual([look("propose-30-0-1", 2), quiet, read]);
      expect(looks[0]).not.toHaveProperty("reading");
      await store.close();
    });

    it("gives back whole what a weekly reading said, and a look recorded before there was one", async () => {
      const store = await open();
      const quiet = { ...look("propose-week-31-quiet", 0), week: QUIET_WEEK };
      const read = { ...look("propose-week-32-1", 4), week: WEEK_WITH_A_FINDING };
      const researched = [RESEARCH_THAT_ANSWERED, RESEARCH_THAT_FAILED].map((research, index) => ({
        ...look(`propose-week-research-${index}`, 4),
        research,
      }));
      await record(store, look("propose-30-0-1", 2), quiet, read, ...researched);
      const [before, ...looks] = await looksIn(store);
      expect(looks).toEqual([quiet, read, ...researched]);
      expect(before?.week).toBeUndefined();
      expect(before?.research).toBeUndefined();
      await store.close();
    });

    it("gives back whole what was asked, found, put off, compared and closed of the open issues", async () => {
      const store = await open();
      const issues = [ISSUES_ASKED, ISSUES_READ, ISSUES_PUT_OFF, ISSUES_UNCHANGED, ISSUES_CLOSED];
      const recorded = issues.map((each, index) => ({ ...look(`propose-issues-${index}`, 4), issues: each }));
      await record(store, look("propose-30-0-1", 2), ...recorded);
      const [before, ...looks] = await looksIn(store);
      expect(looks).toEqual(recorded);
      expect(before?.issues).toBeUndefined();
      await store.close();
    });

    it("keeps one look of a run that is recorded twice, the first, and does not fail", async () => {
      const store = await open();
      await record(store, look("propose-30-0-1", 3));
      await record(store, look("propose-30-0-2", 4));
      await record(store, look("propose-30-0-1", 3), look("propose-30-0-1", 8));
      expect(await looksIn(store)).toEqual([look("propose-30-0-1", 3), look("propose-30-0-2", 4)]);
      await store.close();
    });

    it("records nothing of a look whose transaction fails", async () => {
      const store = await open();
      const cut = new Error("The process died after the look was recorded.");
      const failing = store.transaction(async (tx) => {
        await tx.recordLook(look("propose-30-0-1", 3));
        throw cut;
      });
      await expect(failing).rejects.toThrow(cut);
      expect(await looksIn(store)).toEqual([]);
      await store.close();
    });

    it("leaves out a look that cannot be read, and gives the ones after it", async () => {
      const store = await open();
      const spoiled = { ...look("propose-30-0-2", 4), usage: { ...NO_USAGE, turns: -1 } };
      await record(store, look("propose-30-0-1", 3), spoiled, look("propose-30-0-3", 5));
      expect(await looksIn(store)).toEqual([look("propose-30-0-1", 3), look("propose-30-0-3", 5)]);
      await store.close();
    });

    it("finds the same looks after a process starts again, and goes on from them", async () => {
      const before = await open();
      await record(before, look("propose-30-0-1", 3), look("propose-30-0-2", 4));

      const store = await again(before);
      expect(await looksIn(store)).toEqual([look("propose-30-0-1", 3), look("propose-30-0-2", 4)]);
      await record(store, look("propose-30-0-2", 6), look("propose-30-1-1", 7));
      expect(await looksIn(store)).toEqual([
        look("propose-30-0-1", 3),
        look("propose-30-0-2", 4),
        look("propose-30-1-1", 7),
      ]);
      await store.close();
    });
  });
}
