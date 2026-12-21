import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type EventName, NOTIFICATION_KIND_OF } from "@boros/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../test/temp";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import { SettingsStore } from "../settings/store";

const sent = vi.hoisted(() => ({
  reply: [] as Array<null | { statusCode: number; body: string }>,
  subject: "",
  payloads: [] as string[],
}));
vi.mock("web-push", () => ({
  setVapidDetails: (subject: string) => {
    sent.subject = subject;
  },
  generateVAPIDKeys: () => ({ publicKey: "pub", privateKey: "priv" }),
  sendNotification: async (_subscription: unknown, payload: string) => {
    sent.payloads.push(payload);
    const r = sent.reply.shift();
    if (r) throw r;
    return { statusCode: 201 };
  },
}));

import { noticeProblems } from "./format";

const { Notifier, pushHealth, SUBSCRIPTIONS_FILE } = await import("./notifier");
const brain = join(import.meta.dirname, "../../../../brain");

function setup() {
  const dir = tempDir("notifier");
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(dir, "settings.yaml"),
    changelogFile: join(dir, "changelog.jsonl"),
  });
  const db = new Db(":memory:");
  // A weekday at 10:00: the work period, when active events are pushed.
  const n = new Notifier(
    db,
    new Hub(),
    settings,
    join(dir, "vapid.json"),
    () => new Date(2026, 11, 7, 10, 0),
  );
  n.subscribe({ endpoint: "https://web.push.apple.com/device-1", keys: {} } as never);
  return { n, db, dir };
}

describe("push notifications", () => {
  beforeEach(() => {
    sent.reply = [];
  });

  it("signs with a contact the push services accept (Apple refuses localhost)", () => {
    setup();
    expect(sent.subject).toMatch(/^mailto:[^@]+@[a-z0-9.-]+\.[a-z]+$/);
    expect(sent.subject).not.toContain("localhost");
  });

  it("keeps a refused push for boros doctor, and clears it when a push gets through", async () => {
    const { n, db } = setup();
    sent.reply = [{ statusCode: 403, body: '{"reason":"BadJwtToken"}' }];
    await n.emit("card.needs_decision", "APP-1 needs you", "Which database?");
    expect(pushHealth(db)).toEqual({
      devices: 1,
      problems: [
        expect.objectContaining({
          service: "web.push.apple.com",
          status: 403,
          detail: '{"reason":"BadJwtToken"}',
        }),
      ],
    });
    await n.emit("card.needs_decision", "APP-1 needs you", "Which database?");
    expect(pushHealth(db)).toEqual({ devices: 1, problems: [] });
  });

  it("keeps a long body whole in the notification center and shortens the push to one short line", async () => {
    const { n } = setup();
    sent.payloads = [];
    const body = "Which database? ".repeat(400);
    await n.emit("card.needs_decision", "APP-1 needs you", body);
    expect(n.list()[0]?.body).toBe(body);
    const pushed = JSON.parse(sent.payloads[0] ?? "{}") as { body: string };
    expect(pushed.body.length).toBeLessThanOrEqual(90);
    expect(pushed.body.endsWith("…")).toBe(true);
  });

  it("sends a push that opens the notification itself", async () => {
    const { n } = setup();
    sent.payloads = [];
    await n.emit("card.needs_decision", "APP-1 needs you", "Which database?", "/p/app/fang/APP-1");
    const id = n.list()[0]?.id;
    expect(JSON.parse(sent.payloads[0] ?? "{}")).toMatchObject({ url: `/inbox/${id}` });
  });

  it("forgets a device whose subscription expired", async () => {
    const { n, db } = setup();
    sent.reply = [{ statusCode: 410, body: "gone" }];
    await n.emit("card.needs_decision", "APP-1 needs you", "Which database?");
    expect(pushHealth(db)).toEqual({ devices: 0, problems: [] });
  });
});

describe("the subscriptions snapshot for the watchdog", () => {
  const snapshot = (dir: string) =>
    JSON.parse(readFileSync(join(dir, SUBSCRIPTIONS_FILE), "utf8")) as {
      subscriptions: Array<{ endpoint: string }>;
    };

  it("is written next to vapid.json under the name the watchdog reads", () => {
    expect(SUBSCRIPTIONS_FILE).toBe("push-subscriptions.json");
    const { dir } = setup();
    expect(snapshot(dir).subscriptions.map((s) => s.endpoint)).toEqual([
      "https://web.push.apple.com/device-1",
    ]);
  });

  it("follows a new subscription", () => {
    const { n, dir } = setup();
    n.subscribe({
      endpoint: "https://fcm.googleapis.com/device-2",
      keys: { p256dh: "p", auth: "a" },
    } as never);
    const subscriptions = snapshot(dir).subscriptions;
    expect(subscriptions).toHaveLength(2);
    expect(subscriptions).toContainEqual({
      endpoint: "https://fcm.googleapis.com/device-2",
      keys: { p256dh: "p", auth: "a" },
    });
  });

  it("drops a device whose subscription expired", async () => {
    const { n, dir } = setup();
    sent.reply = [{ statusCode: 410, body: "gone" }];
    await n.emit("card.needs_decision", "APP-1 needs you", "Which database?");
    expect(snapshot(dir).subscriptions).toEqual([]);
  });

  it("is readable only by the user, since it holds the devices' push keys", () => {
    const { dir } = setup();
    expect(statSync(join(dir, SUBSCRIPTIONS_FILE)).mode & 0o777).toBe(0o600);
  });
});

describe("looking up stored notifications", () => {
  it("returns the bodies stored for the titles inside the window", async () => {
    const { n } = setup();
    await n.emit("heart.problem", "Disk full", "first");
    await n.emit("heart.problem", "Disk full", "second");
    await n.emit("heart.problem", "Other", "third");
    const from = new Date(2000, 0, 1);
    const to = new Date(2100, 0, 1);
    expect(n.sentBodies("heart.problem", ["Disk full"], from, to).sort()).toEqual(["first", "second"]);
    expect(n.sentBodies("heart.problem", ["Disk full"], new Date(2100, 0, 1), to)).toEqual([]);
    expect(n.sentBodies("heart.problem", [], from, to)).toEqual([]);
    expect(n.sent("heart.problem", ["Other"], from, to)).toBe(true);
    expect(n.sent("heart.problem", ["Missing"], from, to)).toBe(false);
  });
});

describe("the inbox", () => {
  async function seeded() {
    const t = setup();
    await t.n.emit("card.blocked", "APP-1 blocked", "CI failed", "/p/app");
    await t.n.emit("card.finished", "APP-2 merged", "Card APP-2", "/p/app");
    await t.n.emit("card.blocked", "WEB-1 blocked", "no scope", "/p/web/board");
    await t.n.emit("heart.problem", "Problem in heart", "boom");
    return t;
  }
  const titles = (items: Array<{ title: string }>) => items.map((i) => i.title).sort();

  it("lists only the picked kind, state and project", async () => {
    const { n } = await seeded();
    expect(titles(n.inbox({ kind: "failures" }).items)).toEqual([
      "APP-1 blocked",
      "Problem in heart",
      "WEB-1 blocked",
    ]);
    expect(titles(n.inbox({ kind: "failures", project: "app" }).items)).toEqual(["APP-1 blocked"]);
    expect(n.inbox({ state: "read" }).items).toEqual([]);
  });

  it("does not mix a project with another that starts with the same name", async () => {
    const { n } = setup();
    await n.emit("card.finished", "A-1 merged", "x", "/p/app-two");
    expect(n.inbox({ project: "app" }).items).toEqual([]);
  });

  it("counts each filter's options under the other filters", async () => {
    const { n } = await seeded();
    const { counts } = n.inbox({ kind: "failures", project: "app" });
    expect(counts.kind).toMatchObject({ all: 2, failures: 1, progress: 1, digest: 0 });
    expect(counts.state).toEqual({ all: 1, unread: 1, read: 0 });
    expect(counts.project).toEqual({ all: 3, app: 1, web: 1 });
  });

  it("pages from the newest without repeating or skipping, even at the same instant", async () => {
    const { n } = await seeded();
    const first = n.inbox({ limit: 3 });
    const second = n.inbox({ limit: 3, before: first.next ?? undefined });
    expect(first.items).toHaveLength(3);
    expect(second.items).toHaveLength(1);
    expect(second.next).toBeNull();
    expect(new Set([...first.items, ...second.items].map((i) => i.id)).size).toBe(4);
  });

  it("marks one notification read and leaves the others unread", async () => {
    const { n } = await seeded();
    const [first] = n.inbox({}).items;
    expect(n.markOneRead(first?.id ?? "")).toBe(true);
    expect(n.get(first?.id ?? "")).toMatchObject({ read: true });
    expect(n.unread()).toBe(3);
    expect(n.markOneRead("nope")).toBe(false);
    expect(n.get("nope")).toBeNull();
  });
});

describe("a level for one notification (HEART-183)", () => {
  beforeEach(() => {
    sent.reply = [];
    sent.payloads = [];
  });

  it("stores and pushes by the level given over the event's configured one", async () => {
    const { n } = setup();
    // heart.problem is time_sensitive by default: a passive one is stored, never pushed.
    await n.emit("heart.problem", "Incident (warning): x", "warning", "/p/app/board", { level: "passive" });
    expect(sent.payloads).toEqual([]);
    expect(n.list()[0]).toMatchObject({ event: "heart.problem", level: "passive", pushed: 0 });
    await n.emit("card.finished", "Incident (critical): y", "critical", "/p/app/board", {
      level: "time_sensitive",
    });
    expect(sent.payloads).toHaveLength(1);
    expect(n.list().find((r) => r.title === "Incident (critical): y")).toMatchObject({
      level: "time_sensitive",
      pushed: 1,
    });
  });

  it("stores and pushes a keyed notification once, however often it is emitted", async () => {
    const { n } = setup();
    for (let i = 0; i < 2; i++)
      await n.emit("heart.problem", "Incident (critical): z", "critical", "/p/app/board", {
        level: "time_sensitive",
        key: "incident-change:7",
      });
    expect(sent.payloads).toHaveLength(1);
    expect(n.list().filter((r) => r.title === "Incident (critical): z")).toHaveLength(1);
  });

  it("finds a stored notification by its event, one of its titles and the time it was stored", async () => {
    const { n } = setup();
    await n.emit("breaker.opened", "app: circuit breaker opened", "3 failures");
    const at = Date.parse(n.list()[0]?.at ?? "");
    const around = [new Date(at - 1_000), new Date(at + 1_000)] as const;
    expect(n.sent("breaker.opened", ["other", "app: circuit breaker opened"], ...around)).toBe(true);
    expect(n.sent("heart.problem", ["app: circuit breaker opened"], ...around)).toBe(false);
    expect(n.sent("breaker.opened", ["web: circuit breaker opened"], ...around)).toBe(false);
    expect(n.sent("breaker.opened", ["app: circuit breaker opened"], new Date(at + 1), around[1])).toBe(
      false,
    );
    expect(n.sent("breaker.opened", [], ...around)).toBe(false);
  });
});

describe("what the phone shows for every event", () => {
  beforeEach(() => {
    sent.reply = [];
    sent.payloads = [];
  });

  /** What producers outside the formatter still write: card ids, ISO times, links, raw errors, long text. */
  const RAW: Array<{ title: string; body: string }> = [
    {
      title: "APP-1 parked until 2026-12-21T16:30:00.000Z",
      body: "Quota is out. It resumes at 2026-12-21T16:30:00.000Z",
    },
    { title: "APP-1: PR opened", body: "https://github.com/acme/app/pull/12" },
    {
      title: "APP-1 blocked",
      body: 'Invalid write_request for APP-1 on main: [{"path":["files",0],"message":"Required"}]',
    },
    {
      title: "APP-1 needs you",
      body: "Which database should it use?\nsqlite keeps it simple\npostgres scales\nreply with the name",
    },
    { title: "Paused", body: "Paused until 14:05 UTC: background work. ".repeat(12) },
    { title: "APP-1 merged", body: "[true]" },
  ];

  it("shows no ISO time, UTC, JSON, link, card id or body over the limit for any event, and stores the whole text", async () => {
    const { n, db } = setup();
    db.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES ('app', 'APP-1', 'ready', 'low', ?, 'x')",
      JSON.stringify({ id: "APP-1", title: "Add password reset" }),
    );
    const events = Object.keys(NOTIFICATION_KIND_OF) as EventName[];
    for (const event of events)
      for (const raw of RAW)
        await n.emit(event, raw.title, raw.body, "/p/app/board", { level: "time_sensitive" });
    expect(sent.payloads).toHaveLength(events.length * RAW.length);
    for (const payload of sent.payloads) {
      const { title, body } = JSON.parse(payload) as { title: string; body: string };
      expect(noticeProblems(title, body), `${title} / ${body}`).toEqual([]);
      expect(`${title}\n${body}`).not.toMatch(/APP-1|https?:|write_request/);
    }
    const first = JSON.parse(sent.payloads[0] ?? "{}") as { title: string; body: string };
    expect(first.title).toMatch(/^Add password reset parked until/);
    // The detail screen keeps what the producer wrote.
    const stored = n.list(1000).find((r) => r.title === "APP-1 blocked");
    expect(stored?.body).toContain("write_request");
    expect(stored?.body).toContain('"path"');
  });

  it("pushes a body that already reads well as it was written, both lines", async () => {
    const { n } = setup();
    const bodies = [
      "Spend is high: background work waits until 02:01, holding about $47/h.\nThe 2 cards under way go on.",
      "3 failures on api.github.com in 1/2 min\nboros tries again.",
      "OAuth/OIDC login, node.js upgrade\nOpen Approvals to review each one.",
    ];
    for (const body of bodies)
      await n.emit("heart.problem", "Spend alarm", body, undefined, { level: "time_sensitive" });
    expect(sent.payloads.map((p) => (JSON.parse(p) as { body: string }).body)).toEqual(bodies);
  });

  it("tells a push no device received apart from one a device did", async () => {
    const { n } = setup();
    sent.reply = [{ statusCode: 500, body: "down" }];
    await expect(n.emit("heart.problem", "t", "b", undefined, { level: "time_sensitive" })).resolves.toBe(
      false,
    );
    await expect(n.emit("heart.problem", "u", "b", undefined, { level: "time_sensitive" })).resolves.toBe(
      true,
    );
    const at = new Date(2026, 11, 7, 10, 0);
    expect(n.sent("heart.problem", ["t"], at, at, { pushed: true })).toBe(false);
    expect(n.sent("heart.problem", ["u"], at, at, { pushed: true })).toBe(true);
  });

  it("counts a push stored before deliveries were recorded as received, and a failed one since as not", async () => {
    const { n, db } = setup();
    const at = new Date(2026, 11, 7, 10, 0);
    // What a release before the delivery record stored: the row alone.
    db.run(
      "INSERT INTO notifications (id, event, level, period, title, body, url, pushed, at) VALUES ('old', 'heart.problem', 'time_sensitive', 'work', 'old push', 'b', NULL, 1, ?)",
      at.toISOString(),
    );
    db.run(
      "INSERT INTO notifications (id, event, level, period, title, body, url, pushed, at) VALUES ('quiet', 'heart.problem', 'passive', 'work', 'old inbox', 'b', NULL, 0, ?)",
      at.toISOString(),
    );
    expect(n.sent("heart.problem", ["old push"], at, at, { pushed: true })).toBe(true);
    expect(n.sent("heart.problem", ["old inbox"], at, at, { pushed: true })).toBe(false);
    // A delivered push leaves no record behind; an undelivered one keeps its own.
    sent.reply = [{ statusCode: 500, body: "down" }];
    await n.emit("heart.problem", "failed", "b", undefined, { level: "time_sensitive" });
    await n.emit("heart.problem", "received", "b", undefined, { level: "time_sensitive" });
    const marks = db.all<{ key: string }>("SELECT key FROM kv WHERE key LIKE 'push.undelivered:%'");
    expect(marks).toHaveLength(1);
    expect(n.sent("heart.problem", ["failed"], at, at, { pushed: true })).toBe(false);
  });

  it("forgets the undelivered record of a push a month old and reads it as not pushed", async () => {
    const { n, db } = setup();
    db.run("DELETE FROM push_subscriptions");
    await n.emit("heart.problem", "lonely", "b", undefined, { level: "time_sensitive" });
    const at = new Date(2026, 11, 7, 10, 0);
    expect(db.all("SELECT key FROM kv WHERE key LIKE 'push.undelivered:%'")).toHaveLength(1);
    // The record is far older than the retention: the next emit gives it up.
    db.run("UPDATE kv SET value = ? WHERE key LIKE 'push.undelivered:%'", "2026-10-01T00:00:00.000Z");
    await n.emit("heart.problem", "later", "b", undefined, { level: "passive" });
    expect(db.all("SELECT key FROM kv WHERE key LIKE 'push.undelivered:%'")).toEqual([]);
    expect(n.list().find((x) => x.title === "lonely")?.pushed).toBe(0);
    expect(n.sent("heart.problem", ["lonely"], at, at, { pushed: true })).toBe(false);
  });
});
