import type { Detector, LoggedEvent, SignalSeverity } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { replaceHeart, report, setup, stopHeart } from "../../test/heart-setup";
import { Heart } from "../heart";
import { CULPRIT_DETECTOR } from "../update/culprit";
import { INCIDENT_NOTIFY_SINCE } from "./incidents";

afterEach(stopHeart);

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const DETECTOR = "test-incident-notify";

/**
 * A heart on an injected clock with a detector the test drives: `occur()` makes it raise its problem on one tick and
 * clear it on the next, so each call is one more occurrence of the same incident.
 */
function harness() {
  let clock = new Date("2026-12-10T10:00:00.000Z");
  const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, { now: () => clock });
  t.settings.update({ incidents: { quietMinutes: 30 } });
  const state = {
    firing: false,
    severity: "warning" as SignalSeverity,
    facts: {} as Record<string, string | boolean>,
  };
  const detector: Detector = {
    name: DETECTOR,
    detect: () =>
      state.firing
        ? [
            {
              detector: DETECTOR,
              key: "app",
              project: "app",
              card: null,
              severity: state.severity,
              summary: "the heart failed to start its sessions",
              evidence: { events: [], facts: { title: "Sessions fail to start", ...state.facts } },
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
  const settle = () => t.heart.eventConsumers.idle();
  const h = {
    t,
    state,
    tickAt,
    /** One more occurrence: raised on one tick, cleared on the next, a second apart. */
    occur: async (severity: SignalSeverity = state.severity) => {
      state.severity = severity;
      state.firing = true;
      await tickAt(SECOND);
      state.firing = false;
      await tickAt(SECOND);
    },
    /** Quiet past incidents.quietMinutes: the incident resolves. */
    resolve: async () => {
      await tickAt(31 * MINUTE);
      await settle();
    },
    settle,
    incidents: () => t.heart.incidents.open().filter((i) => i.detector === DETECTOR),
    notifications: () => t.heart.notifier.list(500).filter((n) => n.title.includes("Sessions fail to start")),
  };
  return h;
}

describe("incident notifications (HEART-183)", () => {
  it("sends two notifications for a burst of 68 occurrences: when it opens and when it resolves", async () => {
    const h = harness();
    for (let i = 0; i < 68; i++) await h.occur("critical");
    await h.settle();
    expect(h.incidents()).toEqual([expect.objectContaining({ count: 68, state: "open" })]);
    expect(h.notifications().map((n) => n.title)).toEqual(["Incident (critical): Sessions fail to start"]);

    await h.resolve();
    expect(h.incidents()).toEqual([]);
    expect(
      h
        .notifications()
        .map((n) => n.title)
        .sort(),
    ).toEqual(["Incident (critical): Sessions fail to start", "Incident resolved: Sessions fail to start"]);
  });

  it("pushes only a critical incident", async () => {
    const h = harness();
    await h.occur("warning");
    await h.settle();
    expect(h.notifications()).toEqual([
      expect.objectContaining({ event: "heart.problem", level: "passive", pushed: 0 }),
    ]);

    await h.occur("critical");
    await h.settle();
    const worse = h.notifications().find((n) => n.title.startsWith("Incident worse (critical)"));
    expect(worse).toMatchObject({ level: "time_sensitive", pushed: 1 });
    expect(h.notifications()).toHaveLength(2);
  });

  it("sends one notification when the incident gets worse and none when it repeats", async () => {
    const h = harness();
    await h.occur("info");
    await h.occur("info");
    await h.occur("warning");
    await h.occur("warning");
    await h.settle();
    expect(h.incidents()).toEqual([expect.objectContaining({ count: 4, severity: "warning" })]);
    expect(h.notifications().map((n) => n.title)).toEqual([
      "Incident worse (warning): Sessions fail to start",
      "Incident (info): Sessions fail to start",
    ]);
  });

  it("sends one notification when an operator mitigates the incident", async () => {
    const h = harness();
    await h.occur("warning");
    await h.settle();
    const [incident] = h.incidents();
    if (!incident) throw new Error("the incident did not open");
    h.t.heart.incidents.mark(incident.id, "mitigated");
    await h.settle();
    expect(h.notifications().map((n) => n.title)).toEqual([
      "Incident mitigated: Sessions fail to start",
      "Incident (warning): Sessions fail to start",
    ]);
  });
});

/** One problem of `detector` raised and cleared at once, as the culprit service reports it: an incident opens. */
function raise(t: ReturnType<typeof setup>, detector: string, severity: SignalSeverity = "warning") {
  const now = t.heart.now().toISOString();
  const signal = {
    detector,
    key: "k",
    project: "",
    card: null,
    severity,
    summary: `${detector} saw a problem`,
    evidence: { events: [], facts: { title: `Problem of ${detector}` } },
    openedAt: now,
    seenAt: now,
  };
  return t.heart.incidents.follow({ raised: [signal], cleared: [signal] }, []);
}

function changesOf(t: ReturnType<typeof setup>): Array<Extract<LoggedEvent, { kind: "incident.changed" }>> {
  return t.heart.events
    .after(0, 1000)
    .flatMap((s) => (s.event?.kind === "incident.changed" ? [s.event] : []));
}

describe("incident notifications delivered again, told elsewhere or from before (HEART-183)", () => {
  it("never stores or pushes a change twice when its event is delivered again", async () => {
    let clock = new Date("2026-12-10T10:00:00.000Z");
    const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, { now: () => clock });
    raise(t, "test-replay", "critical");
    await t.heart.eventConsumers.idle();
    const [change] = changesOf(t);
    if (!change) throw new Error("no incident.changed event");
    clock = new Date(clock.getTime() + 60_000);
    await t.heart.notifyIncidentChange(change);
    const told = t.heart.notifier.list().filter((n) => n.title.includes("Problem of test-replay"));
    expect(told).toEqual([expect.objectContaining({ level: "time_sensitive", pushed: 1 })]);
  });

  it("tells a change made before the first tick", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    raise(t, "test-before-tick");
    await t.heart.eventConsumers.idle();
    expect(t.heart.notifier.list().map((n) => n.title)).toContain(
      "Incident (warning): Problem of test-before-tick",
    );
  });

  it("sends nothing for the opening of a detector that alerts on its own, and tells its resolution", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    for (const detector of ["spend-rate", "prompt-growth"]) raise(t, detector);
    await t.heart.eventConsumers.idle();
    expect(t.heart.notifier.list().filter((n) => n.title.startsWith("Incident"))).toEqual([]);

    const [incident] = t.heart.incidents.open().filter((i) => i.detector === "prompt-growth");
    if (!incident) throw new Error("the incident did not open");
    t.heart.incidents.mark(incident.id, "mitigated");
    await t.heart.eventConsumers.idle();
    expect(t.heart.notifier.list().map((n) => n.title)).toEqual([
      "Incident mitigated: Problem of prompt-growth",
    ]);
  });

  it("sends no incident notification for the culprit of a broken release (ADR 0082)", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    raise(t, CULPRIT_DETECTOR);
    const [incident] = t.heart.incidents.open();
    if (!incident) throw new Error("the incident did not open");
    t.heart.incidents.mark(incident.id, "mitigated");
    await t.heart.eventConsumers.idle();
    expect(t.heart.notifier.list().filter((n) => n.title.startsWith("Incident"))).toEqual([]);
  });

  it("never tells the changes recorded before the notifications began on this database", async () => {
    let clock = new Date("2026-12-10T10:00:00.000Z");
    const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, { now: () => clock });
    // A release without incident notifications recorded this change: their start is recorded after it.
    t.heart.eventConsumers.stop();
    raise(t, "test-history");
    t.heart.stop();
    t.heart.d.db.run("DELETE FROM kv WHERE key = ?", INCIDENT_NOTIFY_SINCE);
    t.heart.d.db.run("DELETE FROM event_consumers");
    clock = new Date(clock.getTime() + 60_000);
    const next = new Heart({ ...t.heart.d });
    replaceHeart(next);
    await next.eventConsumers.idle();
    expect(next.d.db.kvGet(INCIDENT_NOTIFY_SINCE)).toBe(clock.toISOString());
    expect(next.notifier.list().filter((n) => n.title.includes("test-history"))).toEqual([]);
  });
});
