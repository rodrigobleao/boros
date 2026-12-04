import { describe, expect, it } from "vitest";
import { agentState } from "./status";

const fang = (state: string) => ({ kind: "fang", state });

describe("agent state in the sidebar", () => {
  it("never says the user is needed just because the fang is idle", () => {
    // The fang finished; its card is being reviewed, waits for CI or merges.
    expect(agentState(fang("waiting_user"), "review").label).toBe("waiting reviewer");
    expect(agentState(fang("waiting_user"), "in_progress").label).toBe("working");
  });

  it("says so when the card really waits for the user", () => {
    expect(agentState(fang("waiting_user"), "needs_decision")).toEqual({
      label: "needs you",
      className: "text-status-attention",
    });
    expect(agentState(fang("waiting_user"), "awaiting_approval").label).toBe("needs approval");
  });

  it("labels reviewers and rescues by what they are", () => {
    expect(agentState({ kind: "chew", state: "running" }, "review").label).toBe("reviewing");
    expect(agentState({ kind: "rescue", state: "waiting_user" }, undefined).label).toBe("your turn");
    expect(agentState({ kind: "rescue", state: "running" }, undefined).label).toBe("rescue");
  });
});
