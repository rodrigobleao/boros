import type { Incident } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { postmortemBrief, postmortemReasons } from "./postmortem";

const OPENED = "2026-12-10T10:00:00.000Z";
const at = (minutes: number) => new Date(Date.parse(OPENED) + minutes * 60_000);

/** A warning incident, resolved 30 minutes after it opened: no trigger of its own. */
function incident(changes: Partial<Incident> = {}): Incident {
  return {
    id: 4,
    detector: "bursts",
    key: "app",
    project: "app",
    card: null,
    severity: "warning",
    summary: "3 cards of app blocked in 30 minutes",
    evidence: { events: [], facts: { blocked: 3 } },
    state: "resolved",
    count: 2,
    openedAt: OPENED,
    lastSeenAt: at(10).toISOString(),
    quietSince: at(10).toISOString(),
    resolvedAt: at(30).toISOString(),
    ...changes,
  };
}

const quiet = { wasCritical: false };

describe("the postmortem trigger (HEART-183)", () => {
  it("needs no postmortem for a short, non-critical incident boros found and that lost nothing", () => {
    expect(postmortemReasons(incident(), quiet, at(30))).toEqual([]);
  });

  it("needs a postmortem when the incident is critical", () => {
    expect(postmortemReasons(incident({ severity: "critical" }), quiet, at(30))).toEqual(["critical"]);
  });

  it("needs a postmortem when the incident was critical before it eased", () => {
    expect(postmortemReasons(incident(), { wasCritical: true }, at(30))).toEqual(["critical"]);
  });

  it("needs a postmortem when the incident lost data", () => {
    const lost = incident({ evidence: { events: [], facts: { dataLost: true } } });
    expect(postmortemReasons(lost, quiet, at(30))).toEqual(["data_lost"]);
  });

  it("needs a postmortem when the incident lasted over an hour", () => {
    expect(postmortemReasons(incident({ resolvedAt: at(60).toISOString() }), quiet, at(60))).toEqual([]);
    expect(postmortemReasons(incident({ resolvedAt: at(61).toISOString() }), quiet, at(61))).toEqual([
      "over_an_hour",
    ]);
    const open = incident({ state: "open", resolvedAt: null, quietSince: null });
    expect(postmortemReasons(open, quiet, at(90))).toEqual(["over_an_hour"]);
  });

  it("needs a postmortem when the user found the problem before boros", () => {
    const found = incident({ evidence: { events: [], facts: { foundBy: "user" } } });
    expect(postmortemReasons(found, quiet, at(30))).toEqual(["found_by_user"]);
    const byBoros = incident({ evidence: { events: [], facts: { foundBy: "heart" } } });
    expect(postmortemReasons(byBoros, quiet, at(30))).toEqual([]);
  });

  it("gives every reason that holds, and a brief that names them", () => {
    const worst = incident({
      severity: "critical",
      evidence: { events: [], facts: { dataLost: true, foundBy: "user" } },
      resolvedAt: at(120).toISOString(),
    });
    const reasons = postmortemReasons(worst, quiet, at(120));
    expect(reasons).toEqual(["critical", "data_lost", "over_an_hour", "found_by_user"]);
    const brief = postmortemBrief(worst, reasons);
    expect(brief).toContain("Postmortem of incident 4");
    expect(brief).toContain(
      "it was critical, it lost data, it lasted over an hour, the user found it before boros did",
    );
    expect(brief).toContain("Create a card for its postmortem");
  });
});
