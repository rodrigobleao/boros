import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

const LIFT = "app is eat-locked in settings: no one turns its eat on until the lock is lifted";

/** A project with a Ready card; eat-locked in settings only once the test says so. */
async function project() {
  const t = setup({ respond: () => "ok" });
  const app = t.heart.projects.get("app");
  await t.backend.createCard(
    app,
    Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-11T00:00:00Z", status: "ready" }),
  );
  await t.heart.cards(app);
  return t;
}

describe("eat-locked projects (FIX-235)", () => {
  it("boros resume refuses with the lock's reason instead of reporting a resumed eat", async () => {
    const t = await project();
    t.settings.update({ feast: { eatLocked: ["app"] } });
    t.heart.economy.setEat("app", "paused", "usage");
    // The CLI's `boros resume` calls resumeQuota directly, not through command().
    const reply = await t.heart.resumeQuota("app");
    expect(reply).toContain(LIFT);
    expect(reply).not.toContain("resumed");
    expect(t.heart.economy.eatState("app")).toEqual({ state: "paused", reason: "usage" });
  });

  it("a kill switch's release resumes the other projects and leaves the locked one off, without an error", async () => {
    const t = await project();
    t.heart.projects.upsert({
      slug: "web",
      name: "web",
      repos: [{ name: "web", path: t.paths.repo, github: "me/web" }],
    });
    t.heart.economy.setEat("app", "eating", null);
    t.heart.economy.setEat("web", "eating", null);
    t.heart.safety.engage(null, "a test of the release");
    t.heart.economy.setEat("app", "idle", null);
    t.heart.economy.setEat("web", "idle", null);
    t.settings.update({ feast: { eatLocked: ["app"] } });
    let reply = "";
    expect(() => {
      reply = t.heart.safety.release(null);
    }).not.toThrow();
    expect(reply).toContain("Kill switch released globally");
    expect(t.heart.economy.eatState("web").state).toBe("eating");
    expect(t.heart.economy.eatState("app").state).toBe("idle");
  });
});
