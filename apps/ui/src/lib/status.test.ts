import { describe, expect, it } from "vitest";
import { agentState, quotaResetOf } from "./status";

const fang = (state: string) => ({ kind: "fang", state });

describe("agent state in the sidebar", () => {
  it("never says the user is needed just because the fang is idle", () => {
    expect(agentState(fang("waiting_user"), "review", true).label).toBe("being reviewed");
    expect(agentState(fang("waiting_user"), "in_progress").label).toBe("between turns");
  });

  it("never says a reviewer is awaited when none runs", () => {
    // Between review rounds the fang fixes the findings; after approval the card waits for CI and the merge.
    expect(agentState(fang("running"), "review").label).toBe("fixing review");
    expect(agentState(fang("waiting_user"), "review", false).label).toBe("checks and merge");
  });

  it("says so when the card really waits for the user", () => {
    expect(agentState(fang("waiting_user"), "needs_decision")).toEqual({
      label: "needs you",
      className: "text-status-attention",
    });
    expect(agentState(fang("waiting_user"), "awaiting_approval").label).toBe("needs approval");
  });

  it("says an approved card is merging, not waiting for the user", () => {
    expect(agentState(fang("waiting_user"), "merging")).toEqual({
      label: "merging",
      className: "text-status-review",
    });
  });

  it("labels reviewers and rescues by what they are", () => {
    expect(agentState({ kind: "chew", state: "running" }, "review").label).toBe("reviewing");
    expect(agentState({ kind: "rescue", state: "waiting_user" }, undefined).label).toBe("your turn");
    expect(agentState({ kind: "rescue", state: "running" }, undefined).label).toBe("rescue");
  });
});

describe("working shows only while a turn runs", () => {
  it("never says working for a session whose card is done or cancelled", () => {
    expect(agentState(fang("running"), "done").label).toBe("finished");
    expect(agentState(fang("running"), "cancelled").label).toBe("finished");
  });

  it("never says working for a session whose turn is not running", () => {
    expect(agentState(fang("waiting_user"), "in_progress").label).toBe("between turns");
    expect(agentState(fang("waiting_user"), undefined).label).toBe("between turns");
    expect(agentState(fang("ended"), "in_progress").label).toBe("ended");
  });

  it("says working while a turn runs", () => {
    expect(agentState(fang("running"), "in_progress").label).toBe("working");
  });
});

describe("when a paused card's quota comes back", () => {
  const win = (usedPct: number | null, resetsAt: string | null) => ({ usedPct, resetsAt, minutes: null });
  const now = Date.parse("2026-12-21T10:00:00.000Z");
  const usage = [
    {
      runtime: "claude",
      session: win(40, "2026-12-21T12:00:00.000Z"),
      weekly: win(100, "2026-12-23T09:00:00.000Z"),
    },
    {
      runtime: "codex",
      session: win(100, "2026-12-21T11:00:00.000Z"),
      weekly: win(10, "2026-12-27T00:00:00.000Z"),
    },
  ] as never;

  it("reads the runtime of the session, never the first runtime listed", () => {
    expect(quotaResetOf(usage, "codex", now)).toBe("2026-12-21T11:00:00.000Z");
  });

  it("reads the window that is used up, even when it is not the session window", () => {
    expect(quotaResetOf(usage, "claude", now)).toBe("2026-12-23T09:00:00.000Z");
  });

  it("knows nothing for a runtime without a reading", () => {
    expect(quotaResetOf(usage, "other", now)).toBeNull();
  });
});
