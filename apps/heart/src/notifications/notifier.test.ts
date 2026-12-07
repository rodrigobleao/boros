import { join } from "node:path";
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

const { Notifier, pushHealth } = await import("./notifier");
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
  return { n, db };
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

  it("keeps a long body whole in the notification center and shortens only the push", async () => {
    const { n } = setup();
    sent.payloads = [];
    const body = "Which database? ".repeat(400);
    await n.emit("card.needs_decision", "APP-1 needs you", body);
    expect(n.list()[0]?.body).toBe(body);
    const pushed = JSON.parse(sent.payloads[0] ?? "{}") as { body: string };
    expect(pushed.body.length).toBe(1000);
    expect(pushed.body.endsWith("…")).toBe(true);
  });

  it("forgets a device whose subscription expired", async () => {
    const { n, db } = setup();
    sent.reply = [{ statusCode: 410, body: "gone" }];
    await n.emit("card.needs_decision", "APP-1 needs you", "Which database?");
    expect(pushHealth(db)).toEqual({ devices: 0, problems: [] });
  });
});
