import { Card, type Incident, type OpenSignal, type SignalSeverity } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { EventLog } from "../events/log";
import { IncidentFollowUp } from "./follow-up";
import { Incidents } from "./incidents";
import { MemoryIncidentIssues } from "./issues";

const T0 = Date.parse("2026-12-10T10:00:00Z");
const MINUTE = 60_000;

const opened: Db[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

/** Real incidents and follow-up over an in-memory database, issues in memory and a clock the test moves. */
function setup(quietMinutes = 30, issues: MemoryIncidentIssues | null = new MemoryIncidentIssues()) {
  const db = new Db(":memory:");
  opened.push(db);
  const clock = { ms: T0 };
  const now = () => new Date(clock.ms);
  const incidents = new Incidents({
    db,
    events: new EventLog(db, { now }),
    now,
    quietMinutes: () => quietMinutes,
  });
  const followUp = new IncidentFollowUp({
    db,
    now,
    issues: () => issues,
    repoOf: (project) => (project === "app" ? "me/app" : null),
    warn: () => {},
  });
  const pending: Promise<void>[] = [];
  const signal = (severity: SignalSeverity): OpenSignal => {
    const at = now().toISOString();
    return {
      detector: "bursts",
      key: "app",
      project: "app",
      card: null,
      severity,
      summary: "3 cards of app blocked in 30 minutes",
      evidence: { events: [], facts: { title: "Cards of app blocked", body: "3 cards blocked" } },
      openedAt: at,
      seenAt: at,
    };
  };
  /** One pass of the registry, followed up as the heart does: changes, then repeats of open incidents. */
  const pass = (raised: OpenSignal[], cleared: OpenSignal[]) => {
    const changes = incidents.follow({ raised, cleared }, []);
    for (const c of changes) pending.push(followUp.changed(c));
    const changed = new Set(changes.map((c) => c.incident.id));
    for (const incident of incidents.open())
      if (incident.count > 1 && !changed.has(incident.id)) pending.push(followUp.repeated(incident));
  };
  const t = {
    incidents,
    followUp,
    at: (minutes: number) => {
      clock.ms = T0 + minutes * MINUTE;
    },
    /** The detector raises the problem (again, after it went quiet). */
    occur: (severity: SignalSeverity = "warning") => {
      const s = signal(severity);
      pass([s], []);
      // Its quiet check held right away: the next occurrence counts as a new one.
      pass([], [s]);
      return incidents.open().at(-1) as Incident;
    },
    /** A tick with nothing raised: incidents quiet long enough resolve. */
    tick: () => pass([], []),
    settle: async () => {
      while (pending.length > 0) await Promise.all(pending.splice(0));
    },
  };
  return t;
}

function fix(): Card {
  return Card.parse({
    id: "FIX-7",
    title: "Fix the blocked cards",
    project: "app",
    repo: "app",
    type: "fix",
    risk: "low",
    status: "ready",
    version: "v1",
    writeScope: ["src/outbox.ts"],
    acceptance: ["cards no longer block"],
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    references: [],
    tokenBudget: 100000,
    createdAt: "2026-12-10T10:00:00.000Z",
  });
}

function fakeCards() {
  const created: Card[] = [];
  const updated: Card[] = [];
  return {
    created,
    updated,
    cards: {
      create: async (card: Card) => {
        created.push(card);
        return card;
      },
      update: async (card: Card) => {
        updated.push(card);
      },
    },
  };
}

describe("incident issues (HEART-158)", () => {
  it("gives one open problem one issue, titled with its severity", async () => {
    const issues = new MemoryIncidentIssues();
    const t = setup(120, issues);
    t.occur("critical");
    t.occur("critical");
    t.occur("critical");
    await t.settle();
    expect(t.incidents.open()).toEqual([expect.objectContaining({ count: 3, severity: "critical" })]);
    expect(issues.issues).toHaveLength(1);
    expect(issues.issues[0]).toMatchObject({ repo: "me/app", title: "[critical] Cards of app blocked" });
    expect(issues.issues[0]?.body).toContain("**Severity:** critical");
  });

  it("adds a count for later occurrences and comments at most once an hour", async () => {
    const issues = new MemoryIncidentIssues();
    const t = setup(120, issues);
    t.occur();
    for (const minute of [5, 10, 59]) {
      t.at(minute);
      t.occur();
    }
    await t.settle();
    expect(issues.issues[0]?.comments).toEqual([]);
    t.at(61);
    t.occur();
    t.at(62);
    t.occur();
    await t.settle();
    expect(issues.issues[0]?.comments).toHaveLength(1);
    expect(issues.issues[0]?.comments[0]).toMatch(/^Seen 4 more times since .*: 5 in all\./);
    t.at(122);
    t.occur();
    await t.settle();
    expect(issues.issues[0]?.comments).toHaveLength(2);
    expect(issues.issues[0]?.comments[1]).toMatch(/^Seen 2 more times since .*: 7 in all\./);
    expect(issues.issues).toHaveLength(1);
    expect(t.incidents.open()[0]?.count).toBe(7);
  });

  it("closes the issue once the incident resolves", async () => {
    const issues = new MemoryIncidentIssues();
    const t = setup(30, issues);
    t.occur();
    t.at(31);
    t.tick();
    await t.settle();
    expect(issues.issues[0]?.closed).toBe(true);
    expect(issues.issues[0]?.comments.at(-1)).toMatch(/^Resolved: /);
  });
});

describe("incident fix cards (HEART-158)", () => {
  it("turns the incident's own issue into the FIX card instead of creating a second issue", async () => {
    const issues = new MemoryIncidentIssues();
    const t = setup(30, issues);
    const incident = t.occur();
    await t.settle();
    const store = fakeCards();
    const card = await t.followUp.fixCard(incident, fix(), store.cards);
    expect(issues.issues).toHaveLength(1);
    expect(store.created).toEqual([]);
    expect(card.issue).toEqual({ number: issues.issues[0]?.number, url: issues.issues[0]?.url });
    expect(issues.cards).toEqual([{ issue: expect.objectContaining({ number: 1 }), card }]);
    expect(store.updated).toEqual([card]);
    expect(t.followUp.cardOf(incident.id)).toBe("FIX-7");
  });

  it("keeps the issue open when the incident resolves once a fix card owns it", async () => {
    const issues = new MemoryIncidentIssues();
    const t = setup(30, issues);
    const incident = t.occur();
    await t.settle();
    await t.followUp.fixCard(incident, fix(), fakeCards().cards);
    t.at(31);
    t.tick();
    await t.settle();
    expect(issues.issues[0]?.closed).toBe(false);
  });

  it("creates the FIX card as usual when incidents have no issues", async () => {
    const t = setup(30, null);
    const incident = t.occur();
    await t.settle();
    const store = fakeCards();
    await t.followUp.fixCard(incident, fix(), store.cards);
    expect(store.created.map((c) => c.id)).toEqual(["FIX-7"]);
    expect(store.updated).toEqual([]);
  });
});
