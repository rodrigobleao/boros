import type { Detector, LoggedEvent } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { report, setup, stopHeart } from "../../test/heart-setup";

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
});
