import type { Incident } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { keepPostmortemFacts, needsPostmortem, postmortemReasons, postmortemRequest } from "./postmortem";

const OPENED = "2026-12-10T10:00:00.000Z";
const NOW = new Date("2026-12-10T12:00:00.000Z");

/** A warning incident, quiet 20 minutes after it opened and resolved 30 minutes later: no rule holds. */
function incident(over: Partial<Incident> = {}, facts: Incident["evidence"]["facts"] = {}): Incident {
  return {
    id: 7,
    detector: "stall",
    key: "app",
    project: "app",
    card: null,
    severity: "warning",
    summary: "cards stall",
    evidence: { events: [], facts },
    state: "resolved",
    count: 2,
    openedAt: OPENED,
    lastSeenAt: "2026-12-10T10:19:00.000Z",
    quietSince: "2026-12-10T10:20:00.000Z",
    resolvedAt: "2026-12-10T10:50:00.000Z",
    ...over,
  };
}

describe("postmortem rule (boros#1238)", () => {
  it("requires a postmortem for a critical incident", () => {
    expect(postmortemReasons(incident({ severity: "critical" }), NOW)).toEqual(["critical"]);
  });

  it("requires a postmortem for an incident that lost data", () => {
    expect(postmortemReasons(incident({}, { lostData: true }), NOW)).toEqual(["lost-data"]);
  });

  it("requires a postmortem for an incident that lasted over an hour", () => {
    const long = incident({ quietSince: "2026-12-10T11:00:01.000Z", resolvedAt: "2026-12-10T11:30:01.000Z" });
    expect(postmortemReasons(long, NOW)).toEqual(["long"]);
  });

  it("requires a postmortem for an incident the user found first", () => {
    expect(postmortemReasons(incident({}, { foundBy: "user" }), NOW)).toEqual(["found-by-user"]);
  });

  it("requires no postmortem for an incident that meets none of the rules", () => {
    expect(needsPostmortem(incident({}, { lostData: false, foundBy: "detector" }), NOW)).toBe(false);
  });

  it("requires a postmortem for each trigger and none without one", () => {
    const long = incident({ quietSince: "2026-12-10T11:30:00.000Z", resolvedAt: "2026-12-10T12:00:00.000Z" });
    const triggered = [
      incident({ severity: "critical" }),
      incident({}, { lostData: true }),
      long,
      incident({}, { foundBy: "user" }),
    ];
    expect(triggered.map((i) => needsPostmortem(i, NOW))).toEqual([true, true, true, true]);
    expect(needsPostmortem(incident(), NOW)).toBe(false);
  });

  it("measures the length up to when the problem went quiet, not the resolution after the quiet time", () => {
    const quietAt59 = incident({
      quietSince: "2026-12-10T10:59:00.000Z",
      resolvedAt: "2026-12-10T11:29:00.000Z",
    });
    expect(needsPostmortem(quietAt59, NOW)).toBe(false);
  });

  it("names every reason that holds in the request to the head", () => {
    const all = incident(
      {
        severity: "critical",
        quietSince: "2026-12-10T11:30:00.000Z",
        resolvedAt: "2026-12-10T12:00:00.000Z",
      },
      { lostData: true, foundBy: "user" },
    );
    const reasons = postmortemReasons(all, NOW);
    expect(reasons).toEqual(["critical", "lost-data", "long", "found-by-user"]);
    const text = postmortemRequest(all, "Cards stall", reasons);
    expect(text).toContain("Incident 7 (critical, `stall`) is resolved and needs a postmortem");
    expect(text).toContain("it lost data");
    expect(text).toContain("the user found it before boros did");
  });

  it("requires a postmortem for an incident that was critical before a milder reading", () => {
    const halfOpen = { events: [4], facts: { state: "half_open" } };
    const evidence = keepPostmortemFacts(incident({ severity: "critical" }), halfOpen);
    expect(evidence).toEqual({ events: [4], facts: { state: "half_open", wasCritical: true } });
    const milder = incident({ severity: "warning", evidence });
    expect(postmortemReasons(milder, NOW)).toEqual(["critical"]);
    // And the reading after that one still knows.
    const later = incident({ severity: "info", evidence: keepPostmortemFacts(milder, halfOpen) });
    expect(postmortemReasons(later, NOW)).toEqual(["critical"]);
  });

  it("keeps lost data and found by the user when a later reading leaves them out or denies them", () => {
    const before = incident({}, { lostData: true, foundBy: "user" });
    const evidence = keepPostmortemFacts(before, {
      events: [],
      facts: { lostData: false, foundBy: "detector" },
    });
    expect(postmortemReasons(incident({ evidence }), NOW)).toEqual(["lost-data", "found-by-user"]);
    const silent = keepPostmortemFacts(before, { events: [], facts: {} });
    expect(postmortemReasons(incident({ evidence: silent }), NOW)).toEqual(["lost-data", "found-by-user"]);
  });

  it("adds no postmortem fact to a later reading of an incident that had none", () => {
    const reading = { events: [1], facts: { state: "half_open" } };
    expect(keepPostmortemFacts(incident(), reading)).toEqual(reading);
  });
});
