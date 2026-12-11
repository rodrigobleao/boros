import type { DigestSweep, SweepMetrics } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { actOnSweepItem, type SweepDeps, showSweep, sweepItemPath, sweepMetricRows } from "./sweep";

const item = { id: 7, title: "Stale flag" };

function deps(answers: { confirm?: boolean; prompt?: string | null } = {}) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const asked: string[] = [];
  const d: SweepDeps = {
    confirm: (q) => {
      asked.push(q);
      return answers.confirm ?? true;
    },
    prompt: (q) => {
      asked.push(q);
      return answers.prompt === undefined ? "fixed elsewhere" : answers.prompt;
    },
    request: async (method, path, body) => {
      calls.push({ method, path, body });
      return { reply: "done" };
    },
  };
  return { d, calls, asked };
}

const metrics = (m: Partial<SweepMetrics> = {}): SweepMetrics => ({
  findings: 0,
  merged: 0,
  findingsPerMergedCard: null,
  sweeps: 0,
  sweptItems: 0,
  itemsPerSweep: null,
  ended: 0,
  obsolete: 0,
  obsoleteShare: null,
  ...m,
});

describe("acting on a sweep item", () => {
  it("promotes after the user confirms", async () => {
    const t = deps();
    expect(await actOnSweepItem("my app", item, "promote", t.d)).toBe("done");
    expect(t.calls).toEqual([{ method: "POST", path: "/api/projects/my%20app/sweep/7/promote", body: {} }]);
  });

  it("promotes nothing when the user cancels", async () => {
    const t = deps({ confirm: false });
    expect(await actOnSweepItem("app", item, "promote", t.d)).toBeNull();
    expect(t.calls).toEqual([]);
  });

  it("drops with the reason the user wrote, trimmed", async () => {
    const t = deps({ prompt: "  the file is gone  " });
    await actOnSweepItem("app", item, "drop", t.d);
    expect(t.calls).toEqual([
      { method: "POST", path: sweepItemPath("app", 7, "drop"), body: { reason: "the file is gone" } },
    ]);
  });

  it.each([null, "   "])("drops nothing without a reason (%j)", async (answer) => {
    const t = deps({ prompt: answer });
    expect(await actOnSweepItem("app", item, "drop", t.d)).toBeNull();
    expect(t.calls).toEqual([]);
  });
});

describe("the sweep metrics", () => {
  it("shows each ratio with its counts", () => {
    const rows = sweepMetricRows(
      metrics({
        findings: 5,
        merged: 2,
        findingsPerMergedCard: 2.5,
        sweeps: 3,
        sweptItems: 10,
        itemsPerSweep: 10 / 3,
        ended: 4,
        obsolete: 1,
        obsoleteShare: 0.25,
      }),
    );
    expect(rows.map((r) => [r.label, r.value, r.hint])).toEqual([
      ["Findings per merged card", "2.5", "5 findings, 2 merged cards in the last 7 days"],
      ["Items per sweep", "3.3", "10 items over 3 sweeps"],
      ["Obsolete share", "25%", "1 of 4 ended items"],
    ]);
  });

  it("shows a dash where there is nothing to divide by", () => {
    expect(sweepMetricRows(metrics()).map((r) => r.value)).toEqual(["–", "–", "–"]);
  });
});

describe("showing the sweep section", () => {
  const open: DigestSweep["open"] = [
    {
      id: 1,
      title: "Stale flag",
      path: "docs/ops.md",
      detail: "names --old",
      kind: "docs",
      card: "APP-1",
      reason: "only words drift",
      failures: 0,
      createdAt: "2026-12-10T00:00:00.000Z",
    },
  ];

  it("hides it from a heart without a sweep ledger, or with nothing in it", () => {
    expect(showSweep(undefined)).toBe(false);
    expect(showSweep({ open: [], metrics: metrics() })).toBe(false);
  });

  it("shows it with an open item or past sweeps", () => {
    expect(showSweep({ open, metrics: metrics() })).toBe(true);
    expect(showSweep({ open: [], metrics: metrics({ ended: 2, obsolete: 1, obsoleteShare: 0.5 }) })).toBe(
      true,
    );
  });
});
