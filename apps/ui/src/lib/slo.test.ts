import type { SloReportView, SloResultView } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { burnState, percent, showSlo, sloHeadline, sloRows, windowDays } from "./slo";

const window7 = { from: "2026-12-06T12:00:00.000Z", to: "2026-12-13T12:00:00.000Z" };

const slo = (s: Partial<SloResultView> = {}): SloResultView => ({
  id: "ready",
  target: 0.95,
  value: 1,
  total: 20,
  bad: 0,
  budgetLeft: 1,
  burned: false,
  window: window7,
  ...s,
});

const report = (slos: SloResultView[], burned = slos.some((s) => s.burned)): SloReportView => ({
  at: window7.to,
  slos,
  burned,
});

describe("SLO formatting", () => {
  it("writes a share as a percentage with at most one decimal", () => {
    expect(percent(1)).toBe("100%");
    expect(percent(0.995)).toBe("99.5%");
    expect(percent(0.12345)).toBe("12.3%");
  });

  it("reads the window in whole days", () => {
    expect(windowDays(report([slo()]))).toBe(7);
    expect(windowDays(report([]))).toBeNull();
  });

  it("states burned, at risk under a quarter of budget left, and healthy", () => {
    expect(burnState(slo({ burned: true, budgetLeft: 0 }))).toBe("burned");
    expect(burnState(slo({ budgetLeft: 0.2 }))).toBe("at risk");
    expect(burnState(slo({ budgetLeft: 0.25 }))).toBe("healthy");
  });

  it("gives one row per SLO in the report's order, with its label, value, target, bad outcomes and budget", () => {
    const rows = sloRows(
      report([
        slo({ id: "decisions", target: 1, value: 1, total: 0, bad: 0 }),
        slo({ id: "ready", target: 0.95, value: 0.9, total: 20, bad: 2, budgetLeft: 0, burned: true }),
      ]),
    );
    expect(rows).toEqual([
      {
        id: "decisions",
        label: "No lost approvals or decisions",
        value: "100%",
        target: "100%",
        bad: "nothing counted",
        budget: "100% budget left",
        state: "healthy",
      },
      {
        id: "ready",
        label: "Ready cards start in time",
        value: "90%",
        target: "95%",
        bad: "2 of 20 bad",
        budget: "0% budget left",
        state: "burned",
      },
    ]);
  });

  it("heads a burned report with its 7-day window and that features wait", () => {
    expect(sloHeadline(report([slo({ burned: true, budgetLeft: 0 })]))).toBe(
      "SLOs (7-day window): error budget burned, features wait",
    );
  });

  it("heads a report with SLOs at risk by their count", () => {
    expect(sloHeadline(report([slo({ budgetLeft: 0.1 }), slo({ id: "board" })]))).toBe(
      "SLOs (7-day window): 1 at risk",
    );
  });

  it("heads a healthy report as all healthy", () => {
    expect(sloHeadline(report([slo()]))).toBe("SLOs (7-day window): all healthy");
  });

  it("shows the SLOs on the general home and boros's own pages only", () => {
    expect(showSlo(null)).toBe(true);
    expect(showSlo("boros")).toBe(true);
    expect(showSlo("my-app")).toBe(false);
  });
});
