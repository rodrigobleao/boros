import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { Incident } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { incidentBrief, operatorInstructions, runbookFor } from "./session";
import { MECHANICAL_REMEDIES } from "./wake";

const brain = join(import.meta.dirname, "..", "..", "..", "..", "brain");

const incident: Incident = {
  id: 4,
  detector: "throughput",
  key: "app",
  project: "app",
  card: null,
  severity: "warning",
  summary: "5 cards of app started in the last 120 minutes and none merged",
  evidence: { events: [12, 15], facts: { started: 5 } },
  state: "open",
  count: 2,
  openedAt: "2026-12-18T10:00:00.000Z",
  lastSeenAt: "2026-12-18T10:05:00.000Z",
  quietSince: null,
  resolvedAt: null,
};

describe("the operator's runbooks", () => {
  it("uses the type's own runbook when the brain has one, else the generic one", () => {
    expect(runbookFor(brain, "throughput").name).toBe("throughput");
    expect(runbookFor(brain, "a-type-with-none").name).toBe("incident");
  });

  it("gives no mechanical type a runbook: its remedy is code", () => {
    const runbooks = readdirSync(join(brain, "runbooks")).map((f) => f.replace(/\.md$/, ""));
    for (const type of Object.keys(MECHANICAL_REMEDIES)) expect(runbooks).not.toContain(type);
  });

  it("builds the instructions from the operator protocol and the runbook", () => {
    const text = operatorInstructions(brain, "throughput");
    expect(text).toContain("You are the boros operator");
    expect(text).toContain("```boros-operator");
    expect(text).toContain("# Runbook: throughput");
    expect(text.indexOf("You are the boros operator")).toBeLessThan(text.indexOf("# Runbook: throughput"));
  });
});

describe("incidentBrief", () => {
  it("gives the incident's type, summary, count and evidence", () => {
    const brief = incidentBrief(incident);
    expect(brief).toContain("- Incident: #4");
    expect(brief).toContain("- Type (detector): throughput");
    expect(brief).toContain("seen 2 times since 2026-12-18T10:00:00.000Z");
    expect(brief).toContain("- started: 5");
    expect(brief).toContain("#12, #15");
  });
});
