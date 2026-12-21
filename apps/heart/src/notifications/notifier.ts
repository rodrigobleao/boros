import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type EventName,
  type InboxNotification,
  type InboxPage,
  type InboxQuery,
  NOTIFICATION_KIND_OF,
  NOTIFICATION_KINDS,
  type NotificationKind,
  type NotificationLevel,
  type Period,
} from "@boros/shared";
import * as webpush from "web-push";
import type { Hub } from "../core/hub";
import type { Db } from "../db/database";
import type { SettingsStore } from "../settings/store";
import { phoneView } from "./format";
import { route } from "./route";

/**
 * The snapshot of the Web Push subscriptions, next to vapid.json. The out-of-band watchdog (apps/watchdog, ADR 0041)
 * reads it to notify the user while the heart is down; it shares no code with the heart, so keep the name and the
 * shape (`{ subscriptions: PushSubscription[] }`) as they are.
 */
export const SUBSCRIPTIONS_FILE = "push-subscriptions.json";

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

const PAGE_SIZE = 30;

/**
 * The kv prefix of a notification routed to push that no device received (`<prefix><id>`): written with the
 * notification and removed once a device takes the push, so a failed send, a heart stopped in the middle and a heart
 * with no subscription all leave it, until `UNDELIVERED_KEEP_MS` has passed: then it is removed and the notification
 * is marked as not pushed. `pushed` alone is only what the routing asked for. A notification stored before
 * this record existed has none, and its `pushed` is believed as it always was.
 */
const UNDELIVERED = "push.undelivered:";

/** How long a push no device received keeps its record, far longer than an incident stays open. */
const UNDELIVERED_KEEP_MS = 30 * 24 * 3600 * 1000;

/** The project a notification's link points into. */
function projectOf(url: string | null): string | null {
  return url?.match(/^\/p\/([^/?#]+)/)?.[1] ?? null;
}

const kindOf = (event: string): NotificationKind =>
  Object.hasOwn(NOTIFICATION_KIND_OF, event) ? NOTIFICATION_KIND_OF[event as EventName] : "system";

function inboxItem(r: NotificationRecord): InboxNotification {
  return {
    id: r.id,
    event: r.event,
    kind: kindOf(r.event),
    level: r.level as NotificationLevel,
    title: r.title,
    body: r.body,
    url: r.url,
    project: projectOf(r.url),
    read: r.read === 1,
    pushed: r.pushed === 1,
    at: r.at,
  };
}

/**
 * Every event is stored in the in-app notification center. Whether it also becomes a push depends on the event's
 * level and the period (work / awake / sleep): see `pushes` (ADR 0026). Each project's digest replaces the summary
 * that used to follow the sleep period.
 */
export class Notifier {
  private vapid: { publicKey: string; privateKey: string };
  private readonly subscriptionsFile: string;

  constructor(
    private readonly db: Db,
    private readonly hub: Hub,
    private readonly settings: SettingsStore,
    vapidFile: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.vapid = loadOrCreateVapid(vapidFile);
    webpush.setVapidDetails(VAPID_SUBJECT, this.vapid.publicKey, this.vapid.privateKey);
    this.subscriptionsFile = join(dirname(vapidFile), SUBSCRIPTIONS_FILE);
    // Subscriptions made before the snapshot existed reach the watchdog too.
    this.snapshotSubscriptions();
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
    this.snapshotSubscriptions();
  }

  /** Whether a notification of this event with one of these titles was stored between two moments, both included. */
  sent(
    event: EventName,
    titles: readonly string[],
    from: Date,
    to: Date,
    options: { pushed?: boolean } = {},
  ): boolean {
    return this.sentBodies(event, titles, from, to, options).length > 0;
  }

  /** The bodies of the notifications of this event with one of these titles stored between two moments, both included. */
  sentBodies(
    event: EventName,
    titles: readonly string[],
    from: Date,
    to: Date,
    options: { pushed?: boolean } = {},
  ): string[] {
    if (titles.length === 0) return [];
    // `pushed` asks for a push a device received: one routed to push with no record of a failed delivery (`emit`).
    const rows = this.db.all<{ body: string }>(
      `SELECT body FROM notifications WHERE event = ? AND title IN (${titles.map(() => "?").join(",")})
         AND at >= ? AND at <= ?${options.pushed ? " AND pushed = 1 AND NOT EXISTS (SELECT 1 FROM kv WHERE key = ? || id)" : ""}`,
      event,
      ...titles,
      from.toISOString(),
      to.toISOString(),
      ...(options.pushed ? [UNDELIVERED] : []),
    );
    return rows.map((row) => row.body);
  }

  /**
   * Store a notification and push it when its level and the period say so. `options.level` overrides the event's
   * configured level for this notification alone (an incident's comes from its severity, ADR 0096). `options.key`
   * makes it idempotent: the id is derived from the key, and a notification whose id is already stored is neither
   * stored nor pushed again (an event consumer's handler delivered twice, ADR 0072). The push shows the phone view of
   * the text (`phoneView`); the stored notification keeps the whole text for the detail screen. Resolves to whether
   * a device received the push; a push no device received keeps its `UNDELIVERED` record, since `pushed` is only what
   * the routing asked for.
   */
  async emit(
    event: EventName,
    title: string,
    body: string,
    url?: string,
    options: { level?: NotificationLevel; key?: string } = {},
  ): Promise<boolean> {
    const keyed = options.key === undefined ? null : notificationId(options.key);
    if (keyed !== null && this.get(keyed)) return false;
    const n = this.settings.get().notifications;
    const at = this.now();
    const { period, level, push } = route(event, at, n, options.level);
    const id = keyed ?? randomUUID();
    // Before the notification itself, so a pushed one is never stored without it; it goes when a device receives it.
    this.forgetStaleUndelivered(at);
    if (push) this.db.kvSet(`${UNDELIVERED}${id}`, at.toISOString());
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
    if (!push) return false;
    const project = projectOf(url ?? null);
    const shown = phoneView(title, body, {
      now: at,
      cardTitle: (card) => this.cardTitle(project, card),
    });
    const short =
      shown.body.length > PUSH_BODY_MAX ? `${shown.body.slice(0, PUSH_BODY_MAX - 1)}…` : shown.body;
    // A tap opens this notification in the Inbox, where its actions are.
    const delivered = await this.push({ title: shown.title, body: short, url: `/inbox/${id}` });
    if (delivered > 0) this.db.run("DELETE FROM kv WHERE key = ?", `${UNDELIVERED}${id}`);
    return delivered > 0;
  }

  /**
   * Give up on the `UNDELIVERED` records older than `UNDELIVERED_KEEP_MS`: a push no device received by then (no
   * device was subscribed, say) never will, and the record would stay for ever. The notification reads as not
   * pushed from then on, which is what the record said, so `sent` still tells it apart from a delivered one.
   */
  private forgetStaleUndelivered(now: Date): void {
    const cutoff = new Date(now.getTime() - UNDELIVERED_KEEP_MS).toISOString();
    const stale = this.db.all<{ key: string }>(
      "SELECT key FROM kv WHERE key LIKE ? AND value < ?",
      `${UNDELIVERED}%`,
      cutoff,
    );
    if (stale.length === 0) return;
    this.db.tx(() => {
      for (const { key } of stale) {
        this.db.run("UPDATE notifications SET pushed = 0 WHERE id = ?", key.slice(UNDELIVERED.length));
        this.db.run("DELETE FROM kv WHERE key = ?", key);
      }
    });
  }

  /** A card's short title from the board cache, or null when the heart does not know the card. */
  private cardTitle(project: string | null, card: string): string | null {
    const row =
      project === null
        ? this.db.get<{ t: string | null }>(
            "SELECT json_extract(json, '$.title') AS t FROM cards WHERE id = ? LIMIT 1",
            card,
          )
        : this.db.get<{ t: string | null }>(
            "SELECT json_extract(json, '$.title') AS t FROM cards WHERE project = ? AND id = ?",
            project,
            card,
          );
    return row?.t ?? null;
  }

  list(limit = 100): NotificationRecord[] {
    return this.db.all<NotificationRecord>("SELECT * FROM notifications ORDER BY at DESC LIMIT ?", limit);
  }

  /** One page of the Inbox, newest first, with the count behind every filter option. */
  inbox(query: InboxQuery): InboxPage {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (query.kind) {
      const events = Object.entries(NOTIFICATION_KIND_OF)
        .filter(([, kind]) => kind === query.kind)
        .map(([event]) => event);
      // Events no longer known read as "system" (kindOf), so that filter lists them too.
      const known = Object.keys(NOTIFICATION_KIND_OF);
      const unknown = query.kind === "system" ? ` OR event NOT IN (${known.map(() => "?").join(",")})` : "";
      where.push(`(event IN (${events.map(() => "?").join(",")})${unknown})`);
      params.push(...events, ...(unknown ? known : []));
    }
    if (query.state) {
      where.push("read = ?");
      params.push(query.state === "read" ? 1 : 0);
    }
    if (query.project) {
      // Compared by prefix length, not LIKE, so no character of the slug is a wildcard.
      const base = `/p/${query.project}`;
      where.push("(url = ? OR substr(url, 1, ?) = ?)");
      params.push(base, base.length + 1, `${base}/`);
    }
    if (query.before) {
      const [at = "", id = ""] = query.before.split("|");
      where.push("(at < ? OR (at = ? AND id < ?))");
      params.push(at, at, id);
    }
    const limit = query.limit ?? PAGE_SIZE;
    const rows = this.db.all<NotificationRecord>(
      `SELECT * FROM notifications ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY at DESC, id DESC LIMIT ?`,
      ...params,
      limit + 1,
    );
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return {
      items: items.map(inboxItem),
      next: rows.length > limit && last ? `${last.at}|${last.id}` : null,
      counts: this.inboxCounts(query),
    };
  }

  get(id: string): InboxNotification | null {
    const row = this.db.get<NotificationRecord>("SELECT * FROM notifications WHERE id = ?", id);
    return row ? inboxItem(row) : null;
  }

  /** False when there is no such notification. */
  markOneRead(id: string): boolean {
    if (!this.get(id)) return false;
    this.db.run("UPDATE notifications SET read = 1 WHERE id = ?", id);
    return true;
  }

  private inboxCounts(query: InboxQuery): InboxPage["counts"] {
    const groups = this.db.all<{ event: string; read: number; url: string | null; n: number }>(
      "SELECT event, read, url, COUNT(*) AS n FROM notifications GROUP BY event, read, url",
    );
    const kind: Record<string, number> = { all: 0 };
    for (const k of NOTIFICATION_KINDS) kind[k] = 0;
    const state: Record<string, number> = { all: 0, unread: 0, read: 0 };
    const project: Record<string, number> = { all: 0 };
    const add = (counts: Record<string, number>, key: string | null, n: number) => {
      counts.all = (counts.all ?? 0) + n;
      if (key !== null) counts[key] = (counts[key] ?? 0) + n;
    };
    for (const g of groups) {
      const is = {
        kind: kindOf(g.event),
        state: g.read === 1 ? "read" : "unread",
        project: projectOf(g.url),
      };
      const kindFits = !query.kind || is.kind === query.kind;
      const stateFits = !query.state || is.state === query.state;
      const projectFits = !query.project || is.project === query.project;
      if (stateFits && projectFits) add(kind, is.kind, g.n);
      if (kindFits && projectFits) add(state, is.state, g.n);
      if (kindFits && stateFits) add(project, is.project, g.n);
    }
    return { kind, state, project };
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

  /** How many devices received the push. */
  private async push(payload: { title: string; body: string; url: string }): Promise<number> {
    const subs = this.db.all<{ endpoint: string; json: string }>("SELECT * FROM push_subscriptions");
    let delivered = 0;
    await Promise.all(
      subs.map(async (s) => {
        const key = `push.error:${s.endpoint}`;
        try {
          await webpush.sendNotification(JSON.parse(s.json), JSON.stringify(payload));
          this.db.run("DELETE FROM kv WHERE key = ?", key);
          delivered += 1;
        } catch (err) {
          const e = err as { statusCode?: number; body?: string; message?: string };
          if (e.statusCode === 404 || e.statusCode === 410) {
            // The device turned notifications off or the subscription expired.
            this.db.run("DELETE FROM push_subscriptions WHERE endpoint = ?", s.endpoint);
            this.db.run("DELETE FROM kv WHERE key = ?", key);
            this.snapshotSubscriptions();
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
    return delivered;
  }

  /**
   * Writes every subscription to the snapshot the watchdog reads, atomically and readable only by the user (it holds
   * the devices' push keys). A failure never stops a subscription or a push: the watchdog keeps the previous snapshot.
   */
  private snapshotSubscriptions(): void {
    try {
      const subscriptions = this.db
        .all<{ json: string }>("SELECT json FROM push_subscriptions ORDER BY created_at, endpoint")
        .map((r) => JSON.parse(r.json) as unknown);
      mkdirSync(dirname(this.subscriptionsFile), { recursive: true });
      const tmp = `${this.subscriptionsFile}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ subscriptions }, null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, this.subscriptionsFile);
    } catch (e) {
      console.error(
        `cannot write the push subscriptions snapshot ${this.subscriptionsFile} for the watchdog: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}

function loadOrCreateVapid(file: string): { publicKey: string; privateKey: string } {
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const keys = webpush.generateVAPIDKeys();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
  return keys;
}

/** A stable notification id for a key: a name-based UUID (version 5 layout over SHA-1), the same for the same key. */
export function notificationId(key: string): string {
  const h = createHash("sha1").update(`boros-notification:${key}`).digest();
  h[6] = ((h[6] ?? 0) & 0x0f) | 0x50;
  h[8] = ((h[8] ?? 0) & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
