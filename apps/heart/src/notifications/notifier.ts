import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { EventName, Period } from "@boros/shared";
import * as webpush from "web-push";
import type { Hub } from "../core/hub";
import type { Db } from "../db/database";
import type { SettingsStore } from "../settings/store";
import { route } from "./route";

export interface NotificationRecord {
  id: string;
  event: EventName;
  level: string;
  period: Period;
  title: string;
  body: string;
  url: string | null;
  pushed: number;
  read: number;
  at: string;
}

/**
 * The contact the push services see in every push (VAPID `sub`). It must be a valid mailto: or https: address:
 * Apple rejects `localhost` with 403 BadJwtToken. A reserved example domain, so no personal address leaves the Mac.
 */
export const VAPID_SUBJECT = "mailto:boros@example.com";

/** Push services refuse payloads over 4 KB; the notification center keeps the whole body. */
const PUSH_BODY_MAX = 1000;

/** The last failed push to a device's push service, kept until a push to it succeeds. */
export interface PushProblem {
  service: string;
  status: number | null;
  detail: string;
  at: string;
}

export interface PushHealth {
  devices: number;
  problems: PushProblem[];
}

/** Read from the database alone, so `boros doctor` can show it while the heart runs. */
export function pushHealth(db: Db): PushHealth {
  const devices = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM push_subscriptions")?.n ?? 0;
  const problems = db
    .all<{ value: string }>("SELECT value FROM kv WHERE key LIKE 'push.error:%'")
    .map((r) => JSON.parse(r.value) as PushProblem);
  return { devices, problems };
}

/**
 * Every event is stored in the in-app notification center. Whether it also becomes a push depends on the event's
 * level and the period (work / awake / sleep): see `pushes` (ADR 0026). Each project's digest replaces the summary
 * that used to follow the sleep period.
 */
export class Notifier {
  private vapid: { publicKey: string; privateKey: string };

  constructor(
    private readonly db: Db,
    private readonly hub: Hub,
    private readonly settings: SettingsStore,
    vapidFile: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.vapid = loadOrCreateVapid(vapidFile);
    webpush.setVapidDetails(VAPID_SUBJECT, this.vapid.publicKey, this.vapid.privateKey);
  }

  publicKey(): string {
    return this.vapid.publicKey;
  }

  subscribe(subscription: { endpoint: string }): void {
    this.db.run(
      "INSERT INTO push_subscriptions(endpoint, json, created_at) VALUES (?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET json = excluded.json",
      subscription.endpoint,
      JSON.stringify(subscription),
      this.now().toISOString(),
    );
  }

  async emit(event: EventName, title: string, body: string, url?: string): Promise<void> {
    const n = this.settings.get().notifications;
    const at = this.now();
    const { period, level, push } = route(event, at, n);
    const id = randomUUID();
    this.db.run(
      "INSERT INTO notifications (id, event, level, period, title, body, url, pushed, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id,
      event,
      level,
      period,
      title,
      body,
      url ?? null,
      push ? 1 : 0,
      at.toISOString(),
    );
    this.hub.publish({ type: "notification", event, level, title, body, url });
    const short = body.length > PUSH_BODY_MAX ? `${body.slice(0, PUSH_BODY_MAX - 1)}…` : body;
    if (push) await this.push({ title, body: short, url: url ?? "/" });
  }

  list(limit = 100): NotificationRecord[] {
    return this.db.all<NotificationRecord>("SELECT * FROM notifications ORDER BY at DESC LIMIT ?", limit);
  }

  unread(): number {
    return this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE read = 0")?.n ?? 0;
  }

  markRead(): void {
    this.db.run("UPDATE notifications SET read = 1 WHERE read = 0");
  }

  /** Devices that receive push notifications, and the last failure of each one that is failing. */
  pushHealth(): PushHealth {
    return pushHealth(this.db);
  }

  private async push(payload: { title: string; body: string; url: string }): Promise<void> {
    const subs = this.db.all<{ endpoint: string; json: string }>("SELECT * FROM push_subscriptions");
    await Promise.all(
      subs.map(async (s) => {
        const key = `push.error:${s.endpoint}`;
        try {
          await webpush.sendNotification(JSON.parse(s.json), JSON.stringify(payload));
          this.db.run("DELETE FROM kv WHERE key = ?", key);
        } catch (err) {
          const e = err as { statusCode?: number; body?: string; message?: string };
          if (e.statusCode === 404 || e.statusCode === 410) {
            // The device turned notifications off or the subscription expired.
            this.db.run("DELETE FROM push_subscriptions WHERE endpoint = ?", s.endpoint);
            this.db.run("DELETE FROM kv WHERE key = ?", key);
            return;
          }
          // Never a notification about it: it would fail the same way. boros doctor shows it.
          const problem: PushProblem = {
            service: new URL(s.endpoint).host,
            status: e.statusCode ?? null,
            detail: String(e.body ?? e.message ?? err).slice(0, 300),
            at: this.now().toISOString(),
          };
          this.db.kvSet(key, JSON.stringify(problem));
        }
      }),
    );
  }
}

function loadOrCreateVapid(file: string): { publicKey: string; privateKey: string } {
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const keys = webpush.generateVAPIDKeys();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
  return keys;
}
