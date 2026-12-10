import { describe, expect, it } from "vitest";
import { HEALTH_CONTRACT_VERSION, HealthReport } from "./health";

const report = {
  contract: 1,
  heart: { version: "1.0.0", commit: "a".repeat(40) },
  uptimeSeconds: 12,
  lastTickAt: "2026-12-08T12:00:00.000Z",
  database: { writable: true, error: null },
  update: { state: "idle", drainDeadline: null },
  runningCards: 0,
};

describe("health contract v1", () => {
  it("accepts a complete report", () => {
    expect(HEALTH_CONTRACT_VERSION).toBe(1);
    expect(HealthReport.parse(report)).toEqual(report);
  });

  it("accepts a heart that has not ticked yet and does not know its commit", () => {
    const early = { ...report, lastTickAt: null, heart: { version: "1.0.0", commit: null } };
    expect(HealthReport.parse(early)).toEqual(early);
  });

  it("rejects another contract version", () => {
    expect(HealthReport.safeParse({ ...report, contract: 2 }).success).toBe(false);
  });

  it("rejects a report without the database probe", () => {
    const { database: _, ...rest } = report;
    expect(HealthReport.safeParse(rest).success).toBe(false);
  });

  it("lets an older reader ignore fields added later", () => {
    expect(HealthReport.parse({ ...report, addedLater: true })).toEqual(report);
  });
});
