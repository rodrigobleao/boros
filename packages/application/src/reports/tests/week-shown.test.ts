import { describe, expect, it } from "vitest";
import { findingOfWeek } from "../../testing/weekly-readings.ts";
import { type Look, LookSchema } from "../look.ts";
import { summaryOf, WorkSummarySchema } from "../summary.ts";

const [SINCE, UNTIL] = [1_000, 2_000] as const;
const ASKED = "How do others keep a disk empty?";
const page = {
  claim: "They sweep it.",
  quote: "We sweep the disk each night.",
  address: "https://example.com/d",
};

const look = (run: string, recordedAt: number, told: object): Look =>
  LookSchema.parse({
    run,
    organization: "acme",
    project: "shop",
    recordedAt,
    usage: {
      inputTokens: 1,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 1,
      costMicroUsd: 5,
      durationMs: 1,
      turns: 1,
    },
    ending: "answered",
    opened: [],
    ...told,
  });

const plain = findingOfWeek();
const asks = findingOfWeek({ question: ASKED });
const weekTo = (until: number) => ({
  kind: "read",
  since: 1,
  until,
  streams: 1,
  wentWorst: [],
  wentWell: [],
  findings: [asks, plain],
  unexplained: [],
  trends: [],
});
const read = look("propose-week-900-1", SINCE, { week: weekTo(900) });

const weeksIn = (...looks: readonly Look[]) => {
  const [since, until] = [SINCE, UNTIL].map((instant) => look("x", instant, {}).recordedAt);
  if (since === undefined || until === undefined) throw new Error("There is no window.");
  return summaryOf([], since, until, looks);
};

describe("the weekly readings in a summary", () => {
  it("are those recorded in its days, both ends included, apart from the daily ones", () => {
    const quiet = { kind: "quiet", since: 1, until: 2 };
    const summary = weeksIn(
      look("before", SINCE - 1, { week: quiet }),
      look("first", SINCE, { week: { ...quiet, until: 3 } }),
      look("last", UNTIL, { week: { ...quiet, until: 4 } }),
      look("after", UNTIL + 1, { week: quiet }),
    );
    expect(summary.weeklyReadings.map(({ until }) => until)).toEqual([3, 4]);
    expect(summary.readings).toEqual([]);
  });

  it("hold under a finding what the pages say of its question, also when they were read after these days", () => {
    const pages = [
      { ...page, question: ASKED },
      { ...page, claim: "It is of another.", question: "Another?" },
    ];
    const research = { kind: "answered", until: 900, pages };
    const ofOther = { kind: "failed", until: 800, why: "It broke." };
    const [week] = weeksIn(
      read,
      look("other", SINCE, { research: ofOther }),
      look("later", UNTIL + 1, { research }),
    ).weeklyReadings;
    expect(week).toEqual({
      ...weekTo(900),
      findings: [{ ...asks, research: { kind: "answered", pagesSay: [page] } }, plain],
    });
  });

  it("say that a research failed and why, or that it was not made yet", () => {
    const failed = look("later", SINCE, { research: { kind: "failed", until: 900, why: "It broke." } });
    expect(weeksIn(read, failed).weeklyReadings).toMatchObject([
      { findings: [{ research: { kind: "failed", why: "It broke." } }, {}] },
    ]);
    expect(weeksIn(read).weeklyReadings).toMatchObject([
      { findings: [{ research: { kind: "not_yet" } }, {}] },
    ]);
  });

  it("are read whole from a written summary, and are none in one written before there were any", () => {
    const quiet = look("quiet", SINCE, { week: { kind: "quiet", since: 1, until: 950 } });
    const pages = [{ ...page, question: ASKED }];
    const summary = weeksIn(
      read,
      quiet,
      look("read-1", SINCE, { week: weekTo(901) }),
      look("read-2", SINCE, { week: weekTo(902) }),
      look("answered", SINCE, { research: { kind: "answered", until: 901, pages } }),
      look("failed", SINCE, { research: { kind: "failed", until: 902, why: "It broke." } }),
    );
    expect(summary.weeklyReadings).toHaveLength(4);
    expect(WorkSummarySchema.parse(JSON.parse(JSON.stringify(summary)))).toEqual(summary);
    const { weeklyReadings: _none, ...before } = summary;
    expect(WorkSummarySchema.parse(before).weeklyReadings).toEqual([]);
  });
});
