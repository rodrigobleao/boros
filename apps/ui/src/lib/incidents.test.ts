import type { Incident, OperatorModeRow } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { evidenceLines, incidentsPage, operatorLine, repeatLabel, sortIncidents } from "./incidents";

const incident = (
  id: number,
  severity: Incident["severity"],
  facts: Incident["evidence"]["facts"] = {},
): Incident => ({
  id,
  detector: "ci",
  key: `k${id}`,
  project: "app",
  card: null,
  severity,
  summary: "s",
  evidence: { events: [], facts },
  state: "open",
  count: 1,
  openedAt: "2026-01-01T00:00:00.000Z",
  lastSeenAt: "2026-01-01T00:00:00.000Z",
  quietSince: null,
  resolvedAt: null,
});

describe("the incidents page", () => {
  it("lists the worst incident first, then the oldest", () => {
    const sorted = sortIncidents([incident(1, "info"), incident(3, "critical"), incident(2, "critical")]);
    expect(sorted.map((i) => i.id)).toEqual([2, 3, 1]);
  });

  it("says how often a problem repeated", () => {
    expect(repeatLabel(1)).toBe("seen once");
    expect(repeatLabel(4)).toBe("seen 4 times");
  });

  it("shows the evidence's facts and how many events back it", () => {
    const i = incident(1, "info", { runs: 3, ok: false, who: null });
    i.evidence.events = [4, 5];
    expect(evidenceLines(i)).toEqual(["runs: 3", "ok: false", "who: none", "2 events in the log"]);
  });

  it("shows each type's operator mode with hits and misses", () => {
    const row: OperatorModeRow = { detector: "ci", mode: "shadow", hits: 3, misses: 1 };
    expect(operatorLine(row)).toBe("shadow: 3 hits, 1 miss (75% of 4)");
    expect(operatorLine({ ...row, hits: 0, misses: 0 })).toBe("shadow: 0 hits, 0 misses (no proposals yet)");
  });

  it("sorts the operator rows by type", () => {
    const view = incidentsPage({
      incidents: [],
      operator: [
        { detector: "quota", mode: "acting", hits: 1, misses: 0 },
        { detector: "ci", mode: "shadow", hits: 0, misses: 0 },
      ],
    });
    expect(view.operator.map((o) => o.detector)).toEqual(["ci", "quota"]);
  });
});
