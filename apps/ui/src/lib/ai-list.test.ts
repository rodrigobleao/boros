import type { AiEntry, AiPreview, Settings } from "@boros/shared";
import { describe, expect, it, vi } from "vitest";
import {
  addAi,
  blockedReason,
  commitList,
  healthLabel,
  quotaLabel,
  reorder,
  saveWarning,
  whoTakes,
} from "./ai-list";

const caps = { toolUse: true, contextWindow: 1000, reasoning: true, sandbox: true, web: true, resume: true };
const ai = (id: string): AiEntry => ({
  id,
  runtime: "claude",
  model: "m",
  family: "f",
  authKind: "subscription",
  capabilities: caps,
  roles: ["fang"],
  riskCeiling: "high",
});
const ids = (l: AiEntry[]) => l.map((e) => e.id);
const preview = (p: Partial<AiPreview> = {}): AiPreview => ({ chains: [], blocked: [], uncovered: [], ...p });

describe("reorder", () => {
  const list = [ai("a"), ai("b"), ai("c")];
  it("moves an entry down to a later place", () => expect(ids(reorder(list, 0, 2))).toEqual(["b", "c", "a"]));
  it("moves an entry up to an earlier place", () =>
    expect(ids(reorder(list, 2, 0))).toEqual(["c", "a", "b"]));
  it("ignores a place outside the list", () => expect(reorder(list, 0, 3)).toBe(list));
  it("leaves the list when dropped where it was", () => expect(reorder(list, 1, 1)).toBe(list));
});

describe("labels", () => {
  it("says a rate-limited AI is limited and when it is back", () => {
    expect(healthLabel({ state: "rateLimited", until: "2026-12-03T15:00:00Z" })).toMatch(
      /^Rate limited until /,
    );
  });
  it("names the other health states without vendor wording", () => {
    expect(healthLabel({ state: "ok" })).toBe("Available");
    expect(healthLabel({ state: "notInstalled" })).toBe("Not installed");
    expect(healthLabel({ state: "unreachable" })).toBe("Unreachable");
  });
  it("shows an unknown quota as unknown", () => {
    expect(quotaLabel("Session", { usedPct: null, resetsAt: null })).toBe("Session unknown");
    expect(quotaLabel("Weekly", { usedPct: 41.6, resetsAt: null })).toBe("Weekly 42% used");
  });
});

describe("preview mapping", () => {
  it("finds the reason a role is blocked for an entry", () => {
    const p = preview({
      blocked: [{ id: "a", role: "fang", reason: "capability", detail: "needs tool use" }],
    });
    expect(blockedReason(p, "a", "fang")).toBe("needs tool use");
    expect(blockedReason(p, "a", "chew")).toBeNull();
    expect(blockedReason(undefined, "a", "fang")).toBeNull();
  });
  it("splits a chain into who takes it and the fallbacks", () => {
    const p = preview({
      chains: [
        { role: "fang", risk: "low", chain: ["a", "b", "c"] },
        { role: "chew", risk: "low", chain: [] },
      ],
    });
    expect(whoTakes(p)).toEqual([
      { role: "fang", risk: "low", first: "a", fallbacks: ["b", "c"] },
      { role: "chew", risk: "low", first: null, fallbacks: [] },
    ]);
  });
});

describe("saveWarning", () => {
  it("is null when every role has an AI", () => expect(saveWarning(preview())).toBeNull());
  it("names the roles with no AI", () => {
    const w = saveWarning(preview({ uncovered: [{ role: "chew", risks: ["high"] }] }));
    expect(w).toContain("Review");
    expect(w).toContain("high");
  });
});

describe("commitList", () => {
  const next = [ai("a")];
  const warn = preview({ uncovered: [{ role: "chew", risks: ["low"] }] });
  it("saves without asking when every role has an AI", async () => {
    const d = { preview: async () => preview(), confirm: vi.fn(() => false), save: vi.fn(async () => {}) };
    expect(await commitList(next, d)).toBe(true);
    expect(d.confirm).not.toHaveBeenCalled();
    expect(d.save).toHaveBeenCalledWith(next);
  });
  it("saves when the user confirms the warning", async () => {
    const d = { preview: async () => warn, confirm: vi.fn(() => true), save: vi.fn(async () => {}) };
    expect(await commitList(next, d)).toBe(true);
    expect(d.save).toHaveBeenCalled();
  });
  it("saves nothing when the user cancels the warning", async () => {
    const d = { preview: async () => warn, confirm: vi.fn(() => false), save: vi.fn(async () => {}) };
    expect(await commitList(next, d)).toBe(false);
    expect(d.save).not.toHaveBeenCalled();
  });
});

describe("addAi", () => {
  const tier = { reasoning: "r", standard: "s", fast: "f" };
  const runtimes = {
    claude: { enabled: true, tiers: tier },
    codex: { enabled: true, tiers: tier },
    fake: { enabled: true, tiers: tier },
  } as Settings["runtimes"];
  const addable = [{ runtime: "claude" as const, authKind: "subscription" as const, models: ["s", "x"] }];
  it("adds an installed runtime's model at the end with a free id", () => {
    const out = addAi([ai("claude-x")], addable, "claude", "x", runtimes);
    expect(ids(out)).toEqual(["claude-x", "claude-x-2"]);
    expect(out[1]).toMatchObject({ model: "x", authKind: "subscription", roles: [] });
  });
  it("refuses a runtime that is not addable", () => {
    const list = [ai("a")];
    expect(addAi(list, addable, "codex", "s", runtimes)).toBe(list);
  });
  it("refuses a model the runtime does not offer", () => {
    const list = [ai("a")];
    expect(addAi(list, addable, "claude", "other", runtimes)).toBe(list);
  });
});
