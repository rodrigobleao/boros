import type { Detector, SignalSeverity } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { report, setup, stopHeart } from "../../test/heart-setup";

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
    digestNotes: () =>
      t.heart.d.db
        .all<{ ref: string; title: string }>(
          "SELECT ref, title FROM digest_items WHERE project = 'app' AND ref LIKE 'incident:%' ORDER BY rowid",
        )
        .map((r) => r.title),
    headNotes: () =>
      [...t.heart.headNotes.values()].flat().filter((n) => n.includes("Postmortem of incident")),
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

  it("puts non-critical incident notifications in the project's digest, never critical ones", async () => {
    const h = harness();
    await h.occur("warning");
    await h.occur("warning");
    await h.resolve();
    expect(h.digestNotes()).toEqual([
      "Incident (warning): Sessions fail to start",
      "Incident resolved: Sessions fail to start",
    ]);
    const view = await h.t.heart.digest.view("app");
    expect(view.items.filter((i) => i.ref.startsWith("incident:")).map((i) => i.title)).toEqual([
      "Incident (warning): Sessions fail to start",
      "Incident resolved: Sessions fail to start",
    ]);
  });

  it("keeps critical incident notifications out of the digest: they push", async () => {
    const h = harness();
    await h.occur("critical");
    await h.resolve();
    expect(h.notifications()).toHaveLength(2);
    expect(h.digestNotes()).toEqual([]);
  });

  it("asks the head for a postmortem once a critical incident resolves", async () => {
    const h = harness();
    await h.occur("critical");
    await h.settle();
    expect(h.headNotes()).toEqual([]);
    await h.resolve();
    expect(h.headNotes()).toEqual([
      expect.stringContaining("It needs a postmortem because it was critical."),
    ]);
  });

  it("asks for no postmortem when a short warning incident boros found resolves", async () => {
    const h = harness();
    await h.occur("warning");
    await h.resolve();
    expect(h.notifications()).toHaveLength(2);
    expect(h.headNotes()).toEqual([]);
  });

  it("asks for a postmortem when the user found the incident first", async () => {
    const h = harness();
    h.state.facts = { foundBy: "user" };
    await h.occur("warning");
    await h.resolve();
    expect(h.headNotes()).toEqual([
      expect.stringContaining("It needs a postmortem because the user found it before boros did."),
    ]);
  });
});
