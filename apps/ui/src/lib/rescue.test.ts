import { describe, expect, it, vi } from "vitest";
import { startRescue } from "./rescue";

function fakes(answer: string | null, request?: () => Promise<unknown>) {
  return {
    ask: vi.fn(() => answer),
    request: vi.fn(
      async (_method: string, _path: string, _body?: unknown): Promise<unknown> =>
        request ? request() : { card: "RESCUE-1", sessionId: "s-1" },
    ),
    openSession: vi.fn(async (_sessionId: string) => {}),
  };
}

describe("starting a rescue", () => {
  it("sends the goal and opens the rescue's own chat", async () => {
    const deps = fakes("  pnpm fails in every card \n");
    expect(await startRescue("app", deps)).toEqual({ kind: "started", sessionId: "s-1" });
    expect(deps.request).toHaveBeenCalledWith("POST", "/api/projects/app/rescue", {
      goal: "pnpm fails in every card",
    });
    expect(deps.openSession).toHaveBeenCalledWith("s-1");
  });

  it("does nothing when the user cancels the question", async () => {
    const deps = fakes(null);
    expect(await startRescue("app", deps)).toEqual({ kind: "cancelled" });
    expect(deps.request).not.toHaveBeenCalled();
  });

  it("says why nothing started when the goal is empty", async () => {
    const deps = fakes("   ");
    const r = await startRescue("app", deps);
    expect(r).toEqual({ kind: "failed", notice: expect.stringContaining("describe what is broken") });
    expect(deps.request).not.toHaveBeenCalled();
  });

  it("reports the heart's or Face ID's error instead of losing it", async () => {
    const deps = fakes("fix it", async () => {
      throw new Error("The operation either timed out or was not allowed.");
    });
    expect(await startRescue("app", deps)).toEqual({
      kind: "failed",
      notice: "Rescue not started: The operation either timed out or was not allowed.",
    });
    expect(deps.openSession).not.toHaveBeenCalled();
  });

  it("fails when the heart's answer has no session", async () => {
    const deps = fakes("fix it", async () => ({ card: "RESCUE-1" }));
    expect(await startRescue("app", deps)).toMatchObject({ kind: "failed" });
    expect(deps.openSession).not.toHaveBeenCalled();
  });
});
