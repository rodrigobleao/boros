import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, setup, stopHeart } from "../../test/heart-setup";
import { GitHubBackend } from "../core/backend";
import { FakeIssues } from "../github/fake-issues";
import { GitHub } from "../github/github";
import { fakeHistory } from "../scheduler/scope-refresh-testing";
import { useScopeHistory } from "./card-changes";

afterEach(stopHeart);

/** A heart on the real GitHub card storage (a fake GitHub), whose default branch moved src/old.ts to src/new.ts. */
async function onBoard() {
  const issues = new FakeIssues();
  const gh: GitHub = Object.assign(Object.create(GitHub.prototype) as GitHub, { issues });
  const t = setup({ respond: () => "ok" }, undefined, { backend: new GitHubBackend(async () => gh) });
  useScopeHistory(t.heart, async () => fakeHistory({ "src/old.ts": { kind: "moved", to: ["src/new.ts"] } }));
  const project = t.heart.projects.get("app");
  if (!project) throw new Error("no project");
  const card = await t.heart.backend.createCard(
    project,
    Card.parse({
      ...newCard("APP-1"),
      project: "app",
      status: "ready",
      writeScope: ["src/old.ts"],
      createdAt: "2026-01-01T00:00:00Z",
    }),
  );
  const issue = () => {
    const found = issues.issues.find((i) => i.title.startsWith("APP-1 "));
    if (!found) throw new Error("no issue for APP-1");
    return found;
  };
  const boardStatus = () => issues.boardValues(issues.boards[0]?.id ?? "", issue().nodeId)["Card status"];
  return { ...t, issues, project, card, issue, boardStatus };
}

describe("a closed card is never rewritten (FIX-131)", () => {
  it("a write scope refresh from a stale list leaves a card done meanwhile closed, and its board status done", async () => {
    const t = await onBoard();
    const stale = await t.heart.cards(t.project);
    await t.heart.setCardStatus(t.project, t.card, "done");
    const writes = t.issues.writes.length;

    await t.heart.refreshScopes(t.project, stale);

    expect(t.issue().state).toBe("closed");
    expect(t.issue().stateReason).toBe("completed");
    expect(t.boardStatus()).toBe("done");
    expect(t.issues.writes.slice(writes)).toEqual([]);
    expect(t.heart.cachedCard("app", "APP-1")?.status).toBe("done");
  });

  it("a write scope refresh keeps the status the card has now, not the one in the list it was given", async () => {
    const t = await onBoard();
    const stale = await t.heart.cards(t.project);
    await t.heart.setCardStatus(t.project, t.card, "blocked");

    await t.heart.refreshScopes(t.project, stale);

    expect(t.boardStatus()).toBe("blocked");
    expect(t.heart.cachedCard("app", "APP-1")).toMatchObject({
      status: "blocked",
      writeScope: ["src/new.ts"],
    });
  });
});
