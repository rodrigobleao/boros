import type { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { relatedCardIds, relatedCardsBrief } from "./brief";

const card: Card = {
  id: "FIX-3",
  title: "Drop the guard FIX-2 made obsolete",
  project: "app",
  repo: "web",
  type: "fix",
  risk: "low",
  status: "ready",
  version: "v1",
  priorityCritical: false,
  skills: [],
  dependsOn: ["HEART-18"],
  consumes: [],
  produces: [],
  references: [],
  writeScope: ["src/**"],
  tokenBudget: 300000,
  acceptance: ["Once FIX-2 is merged, renaming a retried card works", "FIX-3 keeps its branch"],
  description: "Follows UI-23.",
  createdAt: "2026-12-05T00:00:00Z",
};

describe("related cards", () => {
  it("names the cards a card depends on or mentions, never itself", () => {
    expect(relatedCardIds(card)).toEqual(["HEART-18", "FIX-2", "UI-23"]);
  });

  it("tells a merged card's commit on the default branch, and that branch commits never prove a merge", () => {
    const text = relatedCardsBrief(
      [
        { id: "FIX-2", title: "Keep the branch", status: "done", mergedAs: "b5a29fd" },
        { id: "UI-23", title: "Edit button", status: "in_progress", mergedAs: null },
        { id: "HEART-18", status: undefined, mergedAs: null },
      ],
      "origin/main",
    );
    expect(text).toContain("- FIX-2 Keep the branch: done, merged into origin/main as b5a29fd");
    expect(text).toContain("- UI-23 Edit button: in_progress, not on origin/main");
    expect(text).toContain("- HEART-18: unknown to boros, not on origin/main");
    expect(text).toContain("squash");
  });

  it("is empty when a card names no other card", () => {
    expect(relatedCardsBrief([], "origin/main")).toBe("");
  });
});
