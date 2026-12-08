import { type Card, type CardStatus, FlowMetrics } from "@boros/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { flowMetrics, flowText, recordUserTap } from "./flow";

const HOUR = 3_600_000;
const NOW = new Date("2026-12-08T12:00:00.000Z");
/** The instant `hours` before NOW. */
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR).toISOString();

let db: Db;
let seq = 0;
beforeEach(() => {
  db = new Db(":memory:");
  seq = 0;
});

function card(id: string, status: CardStatus, over: Partial<Card> = {}): void {
  const json: Card = {
    id,
    title: `Card ${id}`,
    project: "app",
    repo: "app",
    type: "feat",
    risk: "low",
    status,
    version: "v1",
    priorityCritical: false,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: ["src/**"],
    tokenBudget: 1000,
    acceptance: ["works"],
    createdAt: ago(48),
    references: [],
    ...over,
  };
  db.run(
    "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES ('app', ?, ?, 'low', ?, ?)",
    id,
    status,
    JSON.stringify(json),
    ago(0),
  );
}

/** A session on a card; returns its id. */
function session(cardId: string, startedHoursAgo = 10, kind = "fang", project = "app"): string {
  const id = `s${++seq}`;
  db.run(
    `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, started_at, ended_at)
     VALUES (?, ?, ?, 'ended', 't', ?, 'fake', 'x', 'x', ?, ?)`,
    id,
    project,
    kind,
    cardId,
    ago(startedHoursAgo),
    ago(startedHoursAgo - 1),
  );
  return id;
}

function message(sessionId: string, role: "user" | "system"): void {
  db.run(
    "INSERT INTO messages (id, session_id, role, text, at) VALUES (?, ?, ?, 'hi', ?)",
    `m${++seq}`,
    sessionId,
    role,
    ago(9),
  );
}

function merged(cardId: string, hoursAgo: number, project = "app"): void {
  db.run(
    "INSERT INTO digest_items (project, kind, ref, card_id, title, detail, created_at) VALUES (?, 'merged', ?, ?, 't', '', ?)",
    project,
    cardId,
    cardId,
    ago(hoursAgo),
  );
}

/** A card that a fang worked on and boros merged. */
function mergedCard(id: string, hoursAgo = 1, over: Partial<Card> = {}): string {
  card(id, "done", over);
  const fang = session(id, hoursAgo + 2);
  merged(id, hoursAgo);
  return fang;
}

function notification(event: string, title: string, url: string, hoursAgo: number): void {
  db.run(
    "INSERT INTO notifications (id, event, level, period, title, body, url, pushed, at) VALUES (?, ?, 'passive', 'awake', ?, '', ?, 0, ?)",
    `n${++seq}`,
    event,
    title,
    url,
    ago(hoursAgo),
  );
}
const reviewChanges = (id: string, project = "app") =>
  notification("card.review_changes", `${id}: review asked for changes`, `/p/${project}`, 3);
const approvalAsked = (id: string, hoursAgo: number) =>
  notification("card.high_risk_approval", `${id} needs your approval`, "/p/app/board", hoursAgo);

const metrics = () => flowMetrics(db, "app", NOW);

describe("flow metrics", () => {
  it("has no rates and no medians on an empty history", () => {
    const empty = { rate: null, count: 0, total: 0 };
    expect(FlowMetrics.parse(metrics())).toEqual({
      project: "app",
      since: ago(7 * 24),
      until: NOW.toISOString(),
      mergeRate: empty,
      fixRounds: { average: null, rounds: 0, cards: 0 },
      unattended: empty,
      leadTime: { medianMs: null, samples: 0 },
      approvalWait: { medianMs: null, samples: 0 },
      changeFail: empty,
    });
    expect(flowText(metrics())).toEqual([]);
  });

  it("counts the merge rate over cards that merged, blocked or were cancelled", () => {
    mergedCard("APP-1");
    card("APP-2", "blocked");
    session("APP-2");
    card("APP-3", "cancelled");
    session("APP-3");
    card("APP-4", "in_progress");
    session("APP-4");
    expect(metrics().mergeRate).toEqual({ rate: 1 / 3, count: 1, total: 3 });
  });

  it("leaves out merges and runs older than the week, and other projects", () => {
    mergedCard("APP-1", 8 * 24);
    card("APP-2", "blocked");
    session("APP-2", 9 * 24);
    card("APP-3", "blocked");
    session("APP-3", 10, "fang", "other");
    merged("OTHER-1", 1, "other");
    session("OTHER-1", 3, "fang", "other");
    expect(metrics().mergeRate.total).toBe(0);
  });

  it("leaves out a merge no agent worked on, such as a lessons pull request", () => {
    card("LES-1", "done");
    merged("LES-1", 1);
    expect(metrics().mergeRate.total).toBe(0);
  });

  it("averages the review rounds of the merged cards", () => {
    mergedCard("APP-1");
    mergedCard("APP-10");
    reviewChanges("APP-1");
    reviewChanges("APP-1");
    reviewChanges("APP-1");
    reviewChanges("APP-10", "other");
    expect(metrics().fixRounds).toEqual({ average: 1.5, rounds: 3, cards: 2 });
  });

  it("calls a card attended after a user message, an approval request or a tap", () => {
    message(mergedCard("APP-1"), "system");
    message(mergedCard("APP-2"), "user");
    mergedCard("APP-3");
    approvalAsked("APP-3", 2);
    mergedCard("APP-4");
    recordUserTap(db, "app", "APP-4", "retry", new Date(ago(2)));
    expect(metrics().unattended).toEqual({ rate: 0.25, count: 1, total: 4 });
  });

  it("takes the median lead time from a card's creation to its merge", () => {
    mergedCard("APP-1", 1, { createdAt: ago(3) });
    mergedCard("APP-2", 1, { createdAt: ago(5) });
    mergedCard("APP-3", 1, { createdAt: ago(101) });
    expect(metrics().leadTime).toEqual({ medianMs: 4 * HOUR, samples: 3 });
  });

  it("takes the median approval wait from the first request to the approval", () => {
    approvalAsked("APP-1", 10);
    approvalAsked("APP-1", 8); // asked again after a restart
    recordUserTap(db, "app", "APP-1", "approval", new Date(ago(6)));
    approvalAsked("APP-2", 3);
    recordUserTap(db, "app", "APP-2", "approval", new Date(ago(1)));
    approvalAsked("APP-3", 5); // still waiting
    expect(metrics().approvalWait).toEqual({ medianMs: 3 * HOUR, samples: 2 });
  });

  it("measures a second approval of a card from the request that followed the first", () => {
    approvalAsked("APP-1", 20);
    recordUserTap(db, "app", "APP-1", "approval", new Date(ago(19)));
    approvalAsked("APP-1", 4);
    recordUserTap(db, "app", "APP-1", "approval", new Date(ago(1)));
    expect(metrics().approvalWait).toEqual({ medianMs: 2 * HOUR, samples: 2 });
  });

  it("fails a change that a later fix card names", () => {
    mergedCard("APP-1", 5);
    mergedCard("APP-2", 5);
    mergedCard("APP-3", 5);
    mergedCard("APP-4", 5);
    const fix = { type: "fix" as const, createdAt: ago(2) };
    card("FIX-1", "ready", { ...fix, title: "Login broke since APP-1" });
    card("FIX-2", "ready", { ...fix, dependsOn: ["APP-2"] });
    // Found while APP-3 was still running: not a failure of what it merged.
    card("FIX-3", "ready", { ...fix, createdAt: ago(6), dependsOn: ["APP-3"] });
    card("FIX-4", "cancelled", { ...fix, title: "APP-3 is wrong" });
    card("APP-5", "ready", { createdAt: ago(2), title: "Extend APP-3" });
    card("FIX-5", "ready", { ...fix, acceptance: ["APP-40 no longer crashes"] });
    expect(metrics().changeFail).toEqual({ rate: 0.5, count: 2, total: 4 });
  });

  it("writes each number with its denominator", () => {
    mergedCard("APP-1", 1, { createdAt: ago(27) });
    card("APP-2", "blocked");
    session("APP-2");
    reviewChanges("APP-1");
    approvalAsked("APP-1", 2);
    recordUserTap(db, "app", "APP-1", "approval", new Date(ago(1.5)));
    expect(flowText(metrics())).toEqual([
      "merge rate 50% (1 of 2 cards)",
      "fix rounds 1.0 per card (1 round, 1 merged card)",
      "unattended 0% (0 of 1 merged cards)",
      "lead time 1.1 d median (1 merged card)",
      "approval wait 30 min median (1 approval)",
      "change fail rate 0% (0 of 1 merged cards)",
    ]);
  });
});
