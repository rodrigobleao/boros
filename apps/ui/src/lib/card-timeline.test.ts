import type { CardTimeline } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { groupRows, layoutSegments, loadTimeline, reloadsTimeline, totalsView } from "./card-timeline";

const tokens = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 };
const phase = (
  status: string,
  kind: string,
  start: string,
  end: string | null,
  durationMs: number,
  extra = {},
) => ({
  status,
  kind,
  start,
  end,
  durationMs,
  runtime: "claude",
  model: "opus",
  sessions: [],
  tokens,
  costUsd: 1,
  backfilled: false,
  ...extra,
});
const timeline = (phases: unknown[], totals = {}): CardTimeline =>
  ({
    project: "app",
    card: "APP-1",
    attempts: [{ attempt: 1, start: "2026-01-01T00:00:00.000Z", end: null, durationMs: 0, phases }],
    totals: { durationMs: 40_000, workingMs: 30_000, waitingMs: 10_000, tokens, costUsd: null, ...totals },
  }) as CardTimeline;

const T0 = Date.parse("2026-01-01T00:00:00.000Z");

describe("card timeline", () => {
  it("sizes segments by duration and greys waiting phases", () => {
    const t = timeline([
      phase("in_progress", "working", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:30.000Z", 30_000),
      phase("ready", "waiting", "2026-01-01T00:00:30.000Z", "2026-01-01T00:00:40.000Z", 10_000),
    ]);
    const s = layoutSegments(t, T0 + 40_000);
    expect(s.map((x) => x.widthPct)).toEqual([75, 25]);
    expect(s[0]?.className).toBe("bg-status-running");
    expect(s[1]?.className).toContain("bg-status-idle");
  });

  it("grows an open phase with the current time", () => {
    const t = timeline([phase("in_progress", "working", "2026-01-01T00:00:00.000Z", null, 5_000)]);
    expect(layoutSegments(t, T0 + 20_000)[0]?.durationMs).toBe(20_000);
  });

  it("shows an unknown cost as unknown, never $0", () => {
    const t = timeline([
      phase("review", "working", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:10.000Z", 10_000, {
        costUsd: null,
      }),
    ]);
    expect(groupRows(t, T0)[0]?.rows[0]?.cost).toBe("unknown");
    expect(totalsView(t, T0, T0).find((x) => x.label === "Cost")?.value).toBe("unknown");
  });

  it("marks backfilled phases as approximate", () => {
    const t = timeline([
      phase("review", "working", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:10.000Z", 10_000, {
        backfilled: true,
      }),
    ]);
    expect(groupRows(t, T0)[0]?.rows[0]?.approximate).toBe(true);
  });

  it("reloads only on a card.updated of this card", () => {
    const msg = { type: "card.updated", project: "app", cardId: "APP-1", status: "done" } as const;
    expect(reloadsTimeline(msg, "app", "APP-1")).toBe(true);
    expect(reloadsTimeline(msg, "app", "APP-2")).toBe(false);
  });

  it("reports a failed load with its error", async () => {
    const out = await loadTimeline(
      async () => {
        throw new Error("boom");
      },
      "app",
      "APP-1",
    );
    expect(out).toEqual({ state: "failed", error: "boom" });
  });
});
