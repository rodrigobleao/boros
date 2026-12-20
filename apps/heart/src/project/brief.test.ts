import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { cardBrief, claudeFilesNote, relatedCardIds, relatedCardsBrief } from "./brief";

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

describe("scoped .claude/ files", () => {
  const project = { slug: "app", name: "App", repos: [] } as unknown as Project;
  const brief = (writeScope: string[]) =>
    cardBrief(project, { ...card, writeScope }, { references: [], preyDir: "/prey" });

  it("tells the fang to write a scoped .claude/ file with a shell command in the worktree", () => {
    const text = brief(["src/**", ".claude/rules/lessons/heart.md"]);
    expect(text).toContain("- .claude/ files in this write scope: .claude/rules/lessons/heart.md.");
    expect(text).toContain("sandboxed shell command inside the worktree");
  });

  it("has no .claude/ line when the write scope names no .claude/ path", () => {
    expect(brief(["src/**", "docs/claude.md"])).not.toContain(".claude/");
  });

  it("names only the scoped .claude/ paths, never another one", () => {
    const note = claudeFilesNote([".claude/rules/lessons/heart.md", "src/**"]);
    expect(note).toContain(".claude/rules/lessons/heart.md");
    expect(note).not.toContain(".claude/rules/lessons/general.md");
    expect(note).toContain("never write any other .claude/ path");
  });

  it("leaves protected .claude/ folders and settings to write_request", () => {
    expect(
      claudeFilesNote([".claude/skills/x/SKILL.md", ".claude/hooks/a.sh", ".claude/settings.json"]),
    ).toBe("");
  });
});
