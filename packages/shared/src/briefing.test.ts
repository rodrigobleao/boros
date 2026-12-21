import { describe, expect, it } from "vitest";
import { buildBriefing, renderBriefing } from "./briefing";

const now = new Date("2026-12-21T12:00:00.000Z");
const events = [
  { at: "2026-12-21T07:00:00.000Z", kind: "card.merged", subject: "boros#1" },
  { at: "2026-12-21T09:00:00.000Z", kind: "card.merged", subject: "boros#2" },
  { at: "2026-12-21T10:00:00.000Z", kind: "card.status_changed", subject: "boros#3" },
  { at: "2026-12-21T11:00:00.000Z", kind: "card.status_changed", subject: "boros#4" },
];

describe("buildBriefing", () => {
  it("stamps the briefing with the time it was read", () => {
    const b = buildBriefing({ now, lastSeenAt: null, absenceMinutes: 120, events: [], cards: {} });
    expect(b.at).toBe("2026-12-21T12:00:00.000Z");
    expect(renderBriefing(b).split("\n")[0]).toContain("2026-12-21T12:00:00.000Z");
  });

  it("covers only the events since the user was last here", () => {
    const b = buildBriefing({
      now,
      lastSeenAt: "2026-12-21T08:00:00.000Z",
      absenceMinutes: 120,
      events,
      cards: {},
    });
    expect(b.merged).toEqual(["boros#2"]);
    expect(b.events).toEqual([
      { kind: "card.status_changed", count: 2 },
      { kind: "card.merged", count: 1 },
    ]);
  });

  it("marks the user away from the absence threshold on", () => {
    const base = { now, absenceMinutes: 120, events: [], cards: {} };
    expect(buildBriefing({ ...base, lastSeenAt: "2026-12-21T10:00:00.000Z" }).away).toBe(true);
    expect(buildBriefing({ ...base, lastSeenAt: "2026-12-21T10:01:00.000Z" }).away).toBe(false);
    expect(buildBriefing({ ...base, lastSeenAt: null }).away).toBe(false);
  });

  it("lists the cards still blocked and the live counts", () => {
    const b = buildBriefing({
      now,
      lastSeenAt: null,
      absenceMinutes: 120,
      events: [],
      cards: { ready: 2, blocked: 1 },
      statusChanges: [
        { at: "2026-12-21T09:00:00.000Z", subject: "boros#3", to: "blocked" },
        { at: "2026-12-21T10:00:00.000Z", subject: "boros#3", to: "ready" },
        { at: "2026-12-21T11:00:00.000Z", subject: "boros#4", to: "blocked" },
      ],
    });
    expect(b.blocked).toEqual(["boros#4"]);
    expect(renderBriefing(b)).toContain("Cards now: 2 ready, 1 blocked");
  });
});
