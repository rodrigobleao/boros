import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { isAdoptCard, isHeartCard, isLessonsCard, isRescueCard } from "./support";

afterEach(stopHeart);

describe("card-id leftovers of the identity migration (FIX-210)", () => {
  it("recognises heart cards by their alias when the id is an issue reference", () => {
    expect(isRescueCard({ id: "boros#12", alias: "RESCUE-3" })).toBe(true);
    expect(isAdoptCard({ id: "boros#13", alias: "ADOPT-1" })).toBe(true);
    expect(isLessonsCard({ id: "boros#14", alias: "LESSONS-2" })).toBe(true);
    expect(isHeartCard({ id: "boros#15", alias: "LESSONS-9" })).toBe(true);
    expect(isHeartCard({ id: "RESCUE-4" })).toBe(true);
    expect(isHeartCard({ id: "boros#16", alias: "FIX-1" })).toBe(false);
    expect(isRescueCard({ id: "boros#16" })).toBe(false);
  });

  it("finds the commits merged under a card's old id in the related-cards facts", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    const project = t.heart.projects.get("app");
    await t.backend.createCard(
      project,
      Card.parse({
        ...newCard("web#12"),
        alias: "WEB-3",
        project: "app",
        status: "done",
        title: "Old",
        createdAt: "2026-12-11T00:00:00Z",
      }),
    );
    const repo = tempDir("aliases-related");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
    git("init", "-q", "-b", "main");
    git("config", "user.name", "t");
    git("config", "user.email", "t@example.com");
    git("commit", "-q", "--allow-empty", "-m", "feat(WEB-3): the old work");
    const caller = Card.parse({
      ...newCard("web#20"),
      project: "app",
      status: "ready",
      createdAt: "2026-12-11T00:00:00Z",
      dependsOn: ["web#12"],
    });
    const facts = await t.heart.runner.relatedFacts(project, caller, repo, { fetch: false });
    expect(facts).toContain("web#12");
    expect(facts).not.toMatch(/not (yet )?merged|not on/i);
    expect(facts).toMatch(/[0-9a-f]{7}/);
  });

  it("finds a card's kept worktree under its old id", () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    const project = t.heart.projects.get("app");
    const card = Card.parse({
      ...newCard("web#12"),
      alias: "WEB-3",
      project: "app",
      status: "ready",
      createdAt: "2026-12-11T00:00:00Z",
    });
    expect(t.heart.keptWorktree(project, card)).toBeNull();
    const old = join(t.paths.worktrees, project.slug, "WEB-3");
    mkdirSync(old, { recursive: true });
    expect(t.heart.keptWorktree(project, card)).toBe(old);
  });
});
