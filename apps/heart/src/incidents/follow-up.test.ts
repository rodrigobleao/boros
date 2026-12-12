import type { Incident, NotificationLevel, SignalSeverity } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { EventLog } from "../events/log";
import { IncidentFollowUp } from "./follow-up";
import { Incidents } from "./incidents";
import { MemoryIncidentIssues } from "./issues";
import { POSTMORTEM_AFTER_MS, postmortemReasons } from "./postmortem";

const T0 = Date.parse("2026-12-10T10:00:00Z");
const MINUTE = 60_000;

const opened: Db[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

/** Real incidents and follow-up over an in-memory database, issues in memory and a clock the test moves. */
function setup(quietMinutes = 30) {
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
  const issues = new MemoryIncidentIssues();
  const sent: Array<{ title: string; body: string; level: NotificationLevel }> = [];
  const digest: Array<{ incident: number; title: string; detail: string }> = [];
  const followUp = new IncidentFollowUp({
    db,
    now,
    notify: (title, body, _url, level) => sent.push({ title, body, level }),
    issues: () => issues,
    repoOf: (project) => (project === "app" ? "me/app" : null),
    digest: (incident, item) => digest.push({ incident: incident.id, ...item }),
    warn: () => {},
  });
  const pending: Promise<void>[] = [];
  const t = {
    db,
    incidents,
    issues,
    sent,
    digest,
    followUp,
    at: (minutes: number) => {
      clock.ms = T0 + minutes * MINUTE;
    },
    /** One occurrence of the problem, followed up as the heart does. */
    occur: (severity: SignalSeverity = "warning", facts: Incident["evidence"]["facts"] = {}) => {
      const r = incidents.report({
        detector: "heart.problem",
        key: "outbox",
        project: "app",
        card: null,
        severity,
        summary: "Problem in outbox: write failed",
        evidence: { events: [], facts: { title: "Problem in outbox", body: "write failed", ...facts } },
      });
      pending.push(r.change ? followUp.changed(r.change) : followUp.repeated(r.incident));
      return r.incident;
    },
    /** A tick: incidents quiet long enough resolve, and each change is followed up. */
    tick: () => {
      for (const c of incidents.follow({ raised: [], cleared: [] }, [])) pending.push(followUp.changed(c));
    },
    settle: async () => {
      while (pending.length > 0) await Promise.all(pending.splice(0));
    },
  };
  return t;
}

describe("incident issues (HEART-158)", () => {
  it("gives one open problem one issue, titled with its severity", async () => {
    const t = setup();
    t.occur("critical");
    t.occur("critical");
    t.occur("critical");
    await t.settle();
    expect(t.issues.issues).toHaveLength(1);
    expect(t.issues.issues[0]).toMatchObject({ repo: "me/app", title: "[critical] Problem in outbox" });
    expect(t.issues.issues[0]?.body).toContain("**Severity:** critical");
    expect(t.incidents.open()).toEqual([expect.objectContaining({ count: 3 })]);
  });

  it("adds a count for later occurrences and comments at most once an hour", async () => {
    const t = setup(120);
    t.occur();
    for (const minute of [5, 10, 59]) {
      t.at(minute);
      t.occur();
    }
    await t.settle();
    expect(t.issues.issues[0]?.comments).toEqual([]);
    t.at(61);
    t.occur();
    t.at(62);
    t.occur();
    await t.settle();
    expect(t.issues.issues[0]?.comments).toHaveLength(1);
    expect(t.issues.issues[0]?.comments[0]).toMatch(/^Seen 4 more times since .*: 5 in all\./);
    t.at(122);
    t.occur();
    await t.settle();
    expect(t.issues.issues[0]?.comments).toHaveLength(2);
    expect(t.issues.issues[0]?.comments[1]).toMatch(/^Seen 2 more times since .*: 7 in all\./);
    expect(t.incidents.open()[0]?.count).toBe(7);
  });

  it("closes the issue once the incident resolves, unless a fix card owns it", async () => {
    const t = setup(30);
    const first = t.occur();
    t.at(31);
    t.tick();
    await t.settle();
    expect(t.issues.issues[0]?.closed).toBe(true);
    t.at(40);
    const second = t.occur();
    t.followUp.becameCard(second.id, "FIX-1");
    t.at(71);
    t.tick();
    await t.settle();
    expect(first.id).not.toBe(second.id);
    expect(t.issues.issues[1]?.closed).toBe(false);
  });
});

describe("incident notifications (HEART-158)", () => {
  it("sends two notifications for a burst of 68 occurrences: when it opens and when it resolves", async () => {
    const t = setup(30);
    for (let i = 0; i < 68; i++) {
      t.at(i / 10);
      t.occur();
    }
    expect(t.sent.map((n) => n.title)).toEqual(["Problem in outbox"]);
    expect(t.incidents.open()[0]?.count).toBe(68);
    t.at(20);
    t.tick();
    expect(t.sent).toHaveLength(1);
    t.at(40);
    t.tick();
    await t.settle();
    expect(t.sent.map((n) => n.title)).toEqual(["Problem in outbox", "Problem in outbox: resolved"]);
    expect(t.sent[1]?.body).toContain("68 occurrences");
  });

  it("sends exactly one notification for each state change", async () => {
    const t = setup(30);
    const incident = t.occur();
    t.occur();
    for (const to of ["mitigating", "mitigated"] as const)
      await t.followUp.changed(t.incidents.mark(incident.id, to));
    // Occurring again reopens the mitigated incident: one more change, one more notification.
    t.occur();
    t.occur();
    await t.settle();
    expect(t.sent.map((n) => n.title)).toEqual([
      "Problem in outbox",
      "Problem in outbox: mitigating",
      "Problem in outbox: mitigated",
      "Problem in outbox: open",
    ]);
  });

  it("pushes only critical incidents", async () => {
    const warning = setup();
    warning.occur("warning");
    const critical = setup();
    critical.occur("critical");
    await Promise.all([warning.settle(), critical.settle()]);
    expect(warning.sent.map((n) => n.level)).toEqual(["passive"]);
    expect(critical.sent.map((n) => n.level)).toEqual(["time_sensitive"]);
  });

  it("keeps the incident in the digest, up to date with its state", async () => {
    const t = setup(30);
    const incident = t.occur();
    t.at(31);
    t.tick();
    await t.settle();
    expect(t.digest.map((d) => [d.incident, d.title])).toEqual([
      [incident.id, "Incident 1 open: Problem in outbox"],
      [incident.id, "Incident 1 resolved: Problem in outbox"],
    ]);
  });
});

describe("postmortems (HEART-158)", () => {
  /** An incident resolved after `minutes`, with this severity and these facts. */
  function resolved(
    minutes: number,
    severity: SignalSeverity = "warning",
    facts: Incident["evidence"]["facts"] = {},
  ) {
    const openedAt = new Date(T0).toISOString();
    const incident: Incident = {
      id: 1,
      detector: "bursts",
      key: "app",
      project: "app",
      card: null,
      severity,
      summary: "x",
      evidence: { events: [], facts },
      state: "resolved",
      count: 1,
      openedAt,
      lastSeenAt: openedAt,
      quietSince: openedAt,
      resolvedAt: new Date(T0 + minutes * MINUTE).toISOString(),
    };
    return postmortemReasons(incident, new Date(T0 + minutes * MINUTE));
  }

  it("needs none for a short warning nobody else saw", () => {
    expect(resolved(30)).toEqual([]);
  });

  it("needs one for a critical incident", () => {
    expect(resolved(5, "critical")).toEqual(["critical"]);
  });

  it("needs one when data was lost", () => {
    expect(resolved(5, "warning", { lostData: true })).toEqual(["lost_data"]);
  });

  it("needs one when the incident lasted over an hour", () => {
    expect(resolved(POSTMORTEM_AFTER_MS / MINUTE)).toEqual([]);
    expect(resolved(61)).toEqual(["long"]);
  });

  it("needs one when the user found the problem first", () => {
    expect(resolved(5, "warning", { foundBy: "user" })).toEqual(["found_by_user"]);
  });

  it("posts the postmortem on the issue and keeps it open when the incident resolves", async () => {
    const t = setup(30);
    t.occur("critical");
    t.at(31);
    t.tick();
    await t.settle();
    const issue = t.issues.issues[0];
    expect(issue?.closed).toBe(false);
    expect(issue?.comments.at(-1)).toContain("### Postmortem due");
    expect(issue?.comments.at(-1)).toContain("because it was critical");
    expect(t.sent.at(-1)?.body).toContain("Postmortem due: it was critical.");
    expect(t.digest.at(-1)?.detail).toContain("postmortem due: it was critical");
  });
});
