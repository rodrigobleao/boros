import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { notify, type PushSender, parseSubscriptions, SUBSCRIPTIONS_FILE } from "./notify";
import { tempDir } from "./test-support";

const VAPID = { publicKey: "pub-key", privateKey: "priv-key" };
const sub = (n: number) => ({
  endpoint: `https://web.push.apple.com/device-${n}`,
  keys: { p256dh: "p", auth: "a" },
});

function setup(options: { subscriptions?: unknown; push?: PushSender; desktopFails?: boolean } = {}) {
  const dir = tempDir("notify");
  const vapidFile = join(dir, "vapid.json");
  const subscriptionsFile = join(dir, SUBSCRIPTIONS_FILE);
  writeFileSync(vapidFile, JSON.stringify(VAPID));
  if (options.subscriptions !== undefined)
    writeFileSync(subscriptionsFile, JSON.stringify(options.subscriptions));
  const pushed: Array<{ endpoint: string; payload: string; publicKey: string }> = [];
  const desktop: string[] = [];
  const log: string[] = [];
  const deps = {
    vapidFile,
    subscriptionsFile,
    push:
      options.push ??
      (async (s, payload, vapid) => {
        pushed.push({ endpoint: s.endpoint, payload, publicKey: vapid.publicKey });
      }),
    desktop: async (title: string) => {
      if (options.desktopFails) throw new Error("osascript refused");
      desktop.push(title);
    },
    log: (line: string) => log.push(line),
  } satisfies Parameters<typeof notify>[0];
  return { deps, pushed, desktop, log };
}

describe("notify", () => {
  it("pushes to every subscription in the heart's snapshot with its VAPID keys, and shows a macOS notification", async () => {
    const t = setup({ subscriptions: { subscriptions: [sub(1), sub(2)] } });
    await notify(t.deps, "boros watchdog", "the heart restarted");
    expect(t.pushed.map((p) => p.endpoint)).toEqual([sub(1).endpoint, sub(2).endpoint]);
    expect(t.pushed[0]?.publicKey).toBe("pub-key");
    expect(JSON.parse(t.pushed[0]?.payload ?? "{}")).toMatchObject({
      title: "boros watchdog",
      body: "the heart restarted",
    });
    expect(t.desktop).toEqual(["boros watchdog"]);
  });

  it("logs a failed push and still pushes to the other devices and the Mac", async () => {
    const reached: string[] = [];
    const t = setup({
      subscriptions: { subscriptions: [sub(1), sub(2)] },
      push: async (s) => {
        if (s.endpoint.endsWith("1")) throw Object.assign(new Error("BadJwtToken"), { statusCode: 403 });
        reached.push(s.endpoint);
      },
    });
    await expect(notify(t.deps, "t", "b")).resolves.toBeUndefined();
    expect(reached).toEqual([sub(2).endpoint]);
    expect(t.log).toEqual(["push to web.push.apple.com failed (HTTP 403): BadJwtToken"]);
    expect(t.desktop).toEqual(["t"]);
  });

  it("logs a missing snapshot and still shows the macOS notification", async () => {
    const t = setup();
    await notify(t.deps, "t", "b");
    expect(t.log[0]).toMatch(/^push skipped:/);
    expect(t.desktop).toEqual(["t"]);
  });

  it("logs a failed macOS notification without throwing", async () => {
    const t = setup({ subscriptions: { subscriptions: [sub(1)] }, desktopFails: true });
    await notify(t.deps, "t", "b");
    expect(t.pushed).toHaveLength(1);
    expect(t.log).toEqual(["macOS notification failed: osascript refused"]);
  });
});

describe("parseSubscriptions", () => {
  it("reads the file the heart writes next to vapid.json (apps/heart notifier.ts)", () => {
    expect(SUBSCRIPTIONS_FILE).toBe("push-subscriptions.json");
  });

  it("leaves out entries that are not Web Push subscriptions", () => {
    expect(
      parseSubscriptions({
        subscriptions: [
          sub(1),
          { endpoint: "http://insecure", keys: { p256dh: "p", auth: "a" } },
          { endpoint: 3 },
        ],
      }),
    ).toEqual([sub(1)]);
  });

  it("rejects a file without a subscriptions list", () => {
    expect(() => parseSubscriptions([])).toThrow(/no subscriptions list/);
  });
});
