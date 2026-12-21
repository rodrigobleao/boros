import type { Detector, LoggedEvent } from "@boros/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { report, setup, stopHeart } from "../../test/heart-setup";
import { OWN_ALERTS } from "./incidents";

const pushes = vi.hoisted(() => [] as Array<{ title: string }>);
vi.mock("web-push", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  sendNotification: async (_subscription: unknown, payload: string) => {
    pushes.push(JSON.parse(payload) as { title: string });
    return { statusCode: 201 };
  },
}));

afterEach(stopHeart);

const MINUTE = 60_000;

describe("incidents in the heart (HEART-98)", () => {
  it("opens an incident from a detector's signal on a tick and resolves it once quiet for the configured time", async () => {
    let clock = new Date("2026-12-11T10:00:00.000Z");
    const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, { now: () => clock });
    t.settings.update({ incidents: { quietMinutes: 10 } });
    const state = { firing: true };
    const detector: Detector = {
      name: "test-incidents",
      detect: () =>
        state.firing
          ? [
              {
                detector: "test-incidents",
                key: "app",
                project: "app",
                card: null,
                severity: "critical",
                summary: "a test problem",
                evidence: { events: [], facts: { n: 1 } },
                quiet: () => true,
              },
            ]
          : [],
    };
    t.heart.detectors.register(detector);
    const tickAt = async (ms: number) => {
      clock = new Date(clock.getTime() + ms);
      await t.heart.tick();
    };

    await tickAt(0);
    await tickAt(MINUTE);
    const mine = () => t.heart.incidents.open().filter((i) => i.detector === "test-incidents");
    expect(mine()).toEqual([
      expect.objectContaining({ key: "app", severity: "critical", count: 1, state: "open" }),
    ]);

    state.firing = false;
    await tickAt(MINUTE);
    await tickAt(9 * MINUTE);
    expect(mine()).toHaveLength(1);
    await tickAt(MINUTE);
    expect(mine()).toEqual([]);

    const changes = t.heart.events
      .after(0, 500)
      .map((e) => e.event)
      .filter((e): e is Extract<LoggedEvent, { kind: "incident.changed" }> => e?.kind === "incident.changed")
      .map((e) => [e.data.detector, e.data.from, e.data.to]);
    expect(changes).toEqual([
      ["test-incidents", null, "open"],
      ["test-incidents", "open", "resolved"],
    ]);
  });

  /** A test detector's incident from opening to resolution; `severities` is what it reports on each tick. */
  async function run(options: {
    severities: Array<"critical" | "warning">;
    subscribed?: boolean;
    before?: (t: ReturnType<typeof setup>) => Promise<void>;
  }) {
    let clock = new Date("2026-12-11T10:00:00.000Z");
    const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, { now: () => clock });
    t.settings.update({ incidents: { quietMinutes: 10 } });
    if (options.subscribed !== false)
      t.heart.notifier.subscribe({ endpoint: "https://push.example/1", keys: {} } as never);
    const state = { firing: true, tick: 0 };
    t.heart.detectors.register({
      name: "test-incidents",
      detect: () =>
        state.firing
          ? [
              {
                detector: "test-incidents",
                key: "app",
                project: "app",
                card: null,
                severity:
                  options.severities[Math.min(state.tick++, options.severities.length - 1)] ?? "warning",
                summary: "a test problem",
                evidence: { events: [], facts: { title: "app: circuit breaker opened" } },
                quiet: () => true,
              },
            ]
          : [],
    });
    const tickAt = async (ms: number) => {
      clock = new Date(clock.getTime() + ms);
      await t.heart.tick();
      await t.heart.eventConsumers.idle();
    };
    pushes.length = 0;
    await options.before?.(t);
    await tickAt(0);
    await tickAt(MINUTE);
    state.firing = false;
    await tickAt(MINUTE);
    await tickAt(11 * MINUTE);
    await tickAt(MINUTE);
    return pushes.map((p) => p.title);
  }

  it("pushes the resolution of an incident whose opening was pushed, though its severity fell since", async () => {
    const titles = await run({ severities: ["critical", "warning", "warning"] });
    expect(titles).toEqual([
      "Incident (critical): app: circuit breaker opened",
      "Incident resolved: app: circuit breaker opened",
    ]);
  });

  it("sends no push when an incident the user was not notified of resolves", async () => {
    const titles = await run({ severities: ["warning"] });
    expect(titles).toEqual([]);
  });

  it("sends no push for the resolution when no device received the opening", async () => {
    const titles = await run({ severities: ["critical"], subscribed: false });
    expect(titles).toEqual([]);
  });

  it("pushes the resolution of an incident pushed before resolutions followed the push history", async () => {
    const titles = await run({
      severities: ["warning"],
      before: async (t) => {
        // What an older release stored for the opening it pushed: the row alone, with nothing beside it in kv.
        t.db.run(
          "INSERT INTO notifications (id, event, level, period, title, body, url, pushed, at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)",
          "old-opening",
          "heart.problem",
          "time_sensitive",
          "work",
          "Incident (critical): app: circuit breaker opened",
          "a test problem",
          "/p/app/board",
          "2026-12-11T10:00:30.000Z",
        );
      },
    });
    expect(titles).toEqual(["Incident resolved: app: circuit breaker opened"]);
  });

  it("stores a resolution whose text holds no relative time, which would go stale in the inbox (sweep #164)", async () => {
    let env: ReturnType<typeof setup> | null = null;
    await run({
      severities: ["critical"],
      before: async (t) => {
        env = t;
      },
    });
    const resolved = (env as ReturnType<typeof setup> | null)?.heart.notifier
      .list()
      .find((n) => n.title === "Incident resolved: app: circuit breaker opened");
    expect(resolved?.body).toBe("1 occurrence in all.");
  });

  describe("an incident whose producer alerts on its own", () => {
    const own = { event: "breaker.opened" as const, titles: () => ["app: circuit breaker opened"] };
    beforeEach(() => {
      Object.assign(OWN_ALERTS, { "test-incidents": own });
    });
    afterEach(() => {
      delete (OWN_ALERTS as Record<string, unknown>)["test-incidents"];
    });
    const alert = (level: "passive" | "time_sensitive") => async (t: ReturnType<typeof setup>) => {
      await t.heart.notifier.emit("breaker.opened", "app: circuit breaker opened", "3 failures", undefined, {
        level,
      });
    };

    it("sends no push for the resolution when the alert was stored but only in the inbox", async () => {
      const titles = await run({ severities: ["critical"], before: alert("passive") });
      expect(titles).toEqual([]);
    });

    it("pushes the resolution when the alert was pushed", async () => {
      const titles = await run({ severities: ["warning"], before: alert("time_sensitive") });
      expect(titles).toEqual([
        "app: circuit breaker opened",
        "Incident resolved: app: circuit breaker opened",
      ]);
    });
  });
});
