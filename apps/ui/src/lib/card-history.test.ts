import { describe, expect, it, vi } from "vitest";
import { loadHistory, loadSessionRows, OnDemand, showsLogs, startTab } from "./card-history";

const attempt = (startedAt: string, sessions: string[] = []) => ({
  startedAt,
  endedAt: null,
  outcome: "done",
  reason: null,
  sessions,
});

describe("card history", () => {
  it("shows Logs only for a card that ran", () => {
    expect(showsLogs({ hasRun: true } as never)).toBe(true);
    expect(showsLogs({} as never)).toBe(false);
  });

  it("opens on History from Logs and on Details otherwise", () => {
    expect(startTab(true)).toBe("history");
    expect(startTab(false)).toBe("details");
  });

  it("lists attempts newest first", async () => {
    const request = vi.fn().mockResolvedValue({
      project: "app",
      card: "APP-1",
      hasRun: true,
      attempts: [attempt("2026-01-02T00:00:00.000Z"), attempt("2026-01-01T00:00:00.000Z")],
    });
    const out = await loadHistory(request, "app", "APP-1");
    expect(out.map((a) => a.startedAt)).toEqual(["2026-01-02T00:00:00.000Z", "2026-01-01T00:00:00.000Z"]);
    expect(request).toHaveBeenCalledWith("GET", "/api/cards/app/APP-1/history");
  });

  it("refuses attempts that are not newest first", async () => {
    const request = async () => ({
      project: "app",
      card: "APP-1",
      hasRun: true,
      attempts: [attempt("2026-01-01T00:00:00.000Z"), attempt("2026-01-02T00:00:00.000Z")],
    });
    await expect(loadHistory(request, "app", "APP-1")).rejects.toThrow();
  });

  it("groups the tool calls of a session", async () => {
    const msg = (id: string, role: string) => ({ id, sessionId: "s1", role, text: id, at: "2026-01-01" });
    const rows = await loadSessionRows(
      async () => [msg("a", "assistant"), msg("t1", "tool"), msg("t2", "tool")],
      "s1",
    );
    expect(rows.map((r) => r.kind)).toEqual(["message", "tools"]);
  });

  it("fetches a log only when opened, and once", async () => {
    const fetcher = vi.fn().mockResolvedValue(["row"]);
    const logs = new OnDemand<string[]>(fetcher);
    expect(fetcher).not.toHaveBeenCalled();
    await logs.open("s1");
    await logs.open("s1");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(logs.get("s1")).toEqual({ state: "loaded", data: ["row"] });
  });

  it("keeps the error of a failed load and tries again on retry", async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce(["ok"]);
    const logs = new OnDemand<string[]>(fetcher);
    await logs.open("s1");
    expect(logs.get("s1")).toEqual({ state: "failed", error: "boom" });
    await logs.open("s1").then(() => undefined);
    await logs.retry("s1");
    expect(logs.get("s1")).toEqual({ state: "loaded", data: ["ok"] });
  });
});
