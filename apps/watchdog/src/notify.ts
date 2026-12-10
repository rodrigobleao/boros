import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { sendNotification } from "web-push";

/**
 * The file name of the heart's Web Push subscriptions snapshot, next to vapid.json. The heart writes it
 * (notifications/notifier.ts) whenever its subscriptions change; the two sides share no code (ADR 0041).
 */
export const SUBSCRIPTIONS_FILE = "push-subscriptions.json";

/** The same contact the heart signs its pushes with (Apple refuses `localhost`). */
export const VAPID_SUBJECT = "mailto:boros@example.com";

export interface PushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

/** Sends one push. Throws when the push service refuses it. */
export type PushSender = (subscription: PushSubscription, payload: string, vapid: VapidKeys) => Promise<void>;

/** Shows a macOS notification. Throws when it cannot. */
export type DesktopNotifier = (title: string, body: string) => Promise<void>;

export const webPushSender: PushSender = async (subscription, payload, vapid) => {
  await sendNotification(subscription, payload, {
    vapidDetails: { subject: VAPID_SUBJECT, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
    TTL: 24 * 3600,
    timeout: 15_000,
  });
};

/** Whether web-push loaded (the self-contained copy's check). */
export function webPushLoaded(): boolean {
  return typeof sendNotification === "function";
}

/** AppleScript string literal. */
const appleString = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export const macNotifier: DesktopNotifier = (title, body) =>
  new Promise((resolve, reject) => {
    const script = `display notification ${appleString(body)} with title ${appleString(title)}`;
    execFile("/usr/bin/osascript", ["-e", script], { timeout: 15_000 }, (error, _stdout, stderr) => {
      if (error) reject(new Error(`osascript failed: ${String(stderr).trim() || error.message}`));
      else resolve();
    });
  });

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** The subscriptions in a snapshot; invalid entries are left out. Throws when the file itself is unreadable. */
export function parseSubscriptions(raw: unknown): PushSubscription[] {
  if (!isObject(raw) || !Array.isArray(raw.subscriptions))
    throw new Error("the subscriptions snapshot has no subscriptions list");
  const out: PushSubscription[] = [];
  for (const s of raw.subscriptions) {
    if (!isObject(s) || typeof s.endpoint !== "string" || !s.endpoint.startsWith("https://")) continue;
    const keys = s.keys;
    if (!isObject(keys) || typeof keys.p256dh !== "string" || typeof keys.auth !== "string") continue;
    out.push({ endpoint: s.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } });
  }
  return out;
}

export function parseVapid(raw: unknown): VapidKeys {
  if (!isObject(raw) || typeof raw.publicKey !== "string" || typeof raw.privateKey !== "string")
    throw new Error("vapid.json has no publicKey and privateKey");
  return { publicKey: raw.publicKey, privateKey: raw.privateKey };
}

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));

export interface NotifierDeps {
  vapidFile: string;
  subscriptionsFile: string;
  push: PushSender;
  desktop: DesktopNotifier;
  log: (line: string) => void;
}

/** Push services refuse payloads over 4 KB. */
const BODY_MAX = 1000;

/**
 * Tells the user, by Web Push to the heart's devices (with the heart's VAPID keys) and by a macOS notification.
 * Never throws: every failure is logged, so a failed push never stops the restart ladder.
 */
export async function notify(deps: NotifierDeps, title: string, body: string): Promise<void> {
  const short = body.length > BODY_MAX ? `${body.slice(0, BODY_MAX - 1)}…` : body;
  const payload = JSON.stringify({ title, body: short, url: "/" });
  let targets: { vapid: VapidKeys; subscriptions: PushSubscription[] } | null = null;
  try {
    targets = {
      vapid: parseVapid(readJson(deps.vapidFile)),
      subscriptions: parseSubscriptions(readJson(deps.subscriptionsFile)),
    };
  } catch (e) {
    deps.log(`push skipped: ${e instanceof Error ? e.message : String(e)}`);
  }
  const pushes = (targets?.subscriptions ?? []).map(async (s) => {
    const vapid = targets?.vapid;
    if (!vapid) return;
    try {
      await deps.push(s, payload, vapid);
    } catch (e) {
      const err = e as { statusCode?: unknown; message?: unknown };
      const status = typeof err.statusCode === "number" ? ` (HTTP ${err.statusCode})` : "";
      const service = URL.canParse(s.endpoint) ? new URL(s.endpoint).host : "a push service";
      deps.log(`push to ${service} failed${status}: ${String(err.message ?? e)}`);
    }
  });
  const desktop = deps.desktop(title, short).catch((e: unknown) => {
    deps.log(`macOS notification failed: ${e instanceof Error ? e.message : String(e)}`);
  });
  await Promise.all([...pushes, desktop]);
}
