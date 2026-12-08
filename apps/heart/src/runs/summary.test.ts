import { describe, expect, it } from "vitest";
import { digestItem, END, eatFacts, LICK_CARDS, lickFacts, START } from "./fixtures";
import { buildRunSummary, type RunRecord, runSummaryLine, tokenCount, withDigestItems } from "./summary";

const eat: RunRecord = {
  id: 1,
  project: "app",
  kind: "eat",
  startedAt: START,
  endedAt: END,
  cards: [],
  failures: [],
};
const lick: RunRecord = {
  id: 2,
  project: "app",
  kind: "lick_all",
  startedAt: START,
  endedAt: END,
  cards: LICK_CARDS,
  failures: [{ card: "APP-13", why: "promote_card failed 3 times" }],
};

describe("an eat's summary", () => {
  const s = buildRunSummary(eat, eatFacts());

  it("lists the cards merged during the eat", () => {
    expect(s.merged).toEqual([{ card: "APP-1", title: "Card APP-1" }]);
  });

  it("lists only the blocked cards that ran, with cause and boros's action", () => {
    expect(s.blocked).toEqual([
      {
        card: "APP-2",
        title: "Card APP-2",
        cause: "tests fail on CI",
        action: "boros created FIX-1 for it",
        item: null,
      },
    ]);
  });

  it("says boros stopped a blocked card it created nothing for", () => {
    const facts = eatFacts();
    facts.cards = facts.cards.filter((c) => c.id !== "FIX-1");
    expect(buildRunSummary(eat, facts).blocked[0]?.action).toMatch(/stopped it and left the handoff/);
  });

  it("tells fix cards from other follow-ups created during the eat", () => {
    expect(s.created.map((c) => [c.card, c.kind])).toEqual([
      ["APP-7", "follow-up"],
      ["FIX-1", "fix"],
    ]);
  });

  it("lists only provisional decisions taken during the eat that nobody swapped", () => {
    expect(s.decisions.map((d) => d.id)).toEqual(["D-1"]);
  });

  it("lists the cards waiting for the user, with why", () => {
    expect(s.needsYou).toEqual([
      { card: "APP-3", title: "Card APP-3", status: "needs_decision", why: "Which cache?", item: null },
    ]);
  });

  it("reports the tokens used and what is next", () => {
    expect(s.tokens.total).toBe(21_800);
    expect(s.next).toEqual([
      "Ready: APP-5 waits for APP-2",
      "1 card(s) wait for you: answer them so they continue.",
      "1 blocked card(s): retry them once their cause is fixed.",
      "2 backlog card(s): `lick all` interviews them.",
    ]);
  });

  it("leaves the lick all sections empty", () => {
    expect([s.interviewed, s.failures, s.ready]).toEqual([[], [], []]);
  });
});

describe("a lick all's summary", () => {
  const s = buildRunSummary(lick, lickFacts());

  it("gives each interviewed card its outcome", () => {
    expect(s.interviewed.map((i) => [i.card, i.outcome])).toEqual([
      ["APP-10", "promoted"],
      ["APP-11", "cancelled"],
      ["APP-12", "backlog"],
      ["APP-13", "gave_up"],
      ["APP-14", "other"],
    ]);
  });

  it("lists the cards created, the judge's decisions, the failures and the Ready queue", () => {
    expect(s.created.map((c) => c.card)).toEqual(["APP-15"]);
    expect(s.decisions.map((d) => d.id)).toEqual(["D-6"]);
    expect(s.failures).toEqual([
      { card: "APP-13", title: "Card APP-13", why: "promote_card failed 3 times", item: null },
    ]);
    expect(s.ready.map((r) => r.card)).toEqual(["APP-10", "APP-15"]);
  });

  it("leaves the eat sections empty", () => {
    expect([s.merged, s.blocked, s.needsYou, s.next]).toEqual([[], [], [], []]);
  });
});

describe("digest items behind a summary", () => {
  it("attaches the open item of each decision, blocked, parked and failed card", () => {
    const s = withDigestItems(buildRunSummary(eat, eatFacts()), [
      digestItem(1, "decision", "D-1"),
      digestItem(2, "failure", "APP-2"),
      digestItem(3, "parked", "APP-3"),
    ]);
    expect(s.decisions[0]?.item?.id).toBe(1);
    expect(s.blocked[0]?.item?.id).toBe(2);
    expect(s.needsYou[0]?.item?.id).toBe(3);
  });

  it("leaves an entry whose item was acknowledged without one", () => {
    expect(withDigestItems(buildRunSummary(eat, eatFacts()), []).decisions[0]?.item).toBeNull();
  });
});

describe("the notification's line", () => {
  it("counts an eat's outcome", () => {
    expect(runSummaryLine(buildRunSummary(eat, eatFacts()))).toBe(
      "merged 1 · blocked 1 · created 2 · 1 decision to audit · 1 need you · 21.8k tokens",
    );
  });

  it("counts a lick all's outcome", () => {
    expect(runSummaryLine(buildRunSummary(lick, lickFacts()))).toBe(
      "interviewed 5: 1 promoted, 1 cancelled · created 1 · 1 judge decision to audit · 1 failure · 2 Ready",
    );
  });

  it("writes token counts short", () => {
    expect([tokenCount(950), tokenCount(12_345), tokenCount(1_260_000)]).toEqual(["950", "12.3k", "1.3M"]);
  });
});
