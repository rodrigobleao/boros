import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

const LIFT = "app is eat-locked in settings: no one turns its eat on until the lock is lifted";
const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;

/** A project eat-locked in settings, with a Ready card, whose head answers the user's "go" with `action`. */
async function locked(action: unknown = null) {
  const t = setup({
    respond: (opts, text) =>
      opts.level === "planner" && text.endsWith("go") && action ? block(action) : "ok",
  });
  const project = t.heart.projects.get("app");
  await t.backend.createCard(
    project,
    Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-11T00:00:00Z", status: "ready" }),
  );
  await t.heart.cards(project);
  t.settings.update({ feast: { eatLocked: ["app"] } });
  return t;
}

describe("an eat-locked project (FIX-232)", () => {
  it("refuses boros eat, saying the lock must be lifted", async () => {
    const t = await locked();
    const reply = await t.heart.command("app", "eat");
    expect(reply).toContain(LIFT);
    expect(reply).toContain("remove app from feast.eatLocked");
    expect(t.heart.economy.eatState("app").state).toBe("idle");
    expect(t.heart.running.size).toBe(0);
  });

  it("refuses an operator's eat, even one the user asked for in the head's chat", async () => {
    const t = await locked({ action: "eat", reason: "the user said go" });
    const result = await t.heart.operate("app", { action: "eat", reason: "the user's tap" }, "user");
    expect(result).toEqual({ ok: false, refused: expect.stringContaining(LIFT) });
    await t.heart.chat(t.heart.head("app").id, "go");
    expect(t.heart.economy.eatState("app").state).toBe("idle");
    expect(t.heart.undoLog.list("app")).toEqual([]);
  });

  it("refuses a resume that would turn its eat paused for quota back on", async () => {
    const t = await locked();
    t.heart.economy.setEat("app", "paused", "usage");
    expect(await t.heart.command("app", "resume")).toContain(LIFT);
    expect(t.heart.economy.eatState("app")).toEqual({ state: "paused", reason: "usage" });
  });

  it("is not resumed by the quota auto-resume when its window resets", async () => {
    const t = await locked();
    t.heart.economy.setEat("app", "paused", "usage");
    t.heart.quotaReset(t.heart.economy.runtime(), "session");
    await t.heart.tick();
    expect(t.heart.economy.eatState("app")).toEqual({ state: "paused", reason: "usage" });
  });

  it("takes no agent slot while self-consumption is on", async () => {
    const t = await locked();
    // Self-consumption on for every project (its plan is tested on its own).
    t.settings.update({ selfConsumption: { mode: "on" } });
    expect(t.heart.economy.hungry("app")).toBe(false);
  });

  it("eats again once the lock is lifted", async () => {
    const t = await locked();
    t.settings.update({ feast: { eatLocked: [] } });
    expect(await t.heart.command("app", "eat")).not.toContain(LIFT);
  });

  it("is skipped by a kill switch's release, which gives every other project its eat back", async () => {
    const t = await locked();
    t.settings.update({ feast: { eatLocked: [] } });
    t.heart.projects.upsert({
      slug: "web",
      name: "web",
      repos: [{ name: "web", path: t.paths.repo, github: "me/web" }],
    });
    t.heart.economy.setEat("app", "eating", null);
    t.heart.economy.setEat("web", "eating", null);
    t.heart.safety.engage(null, "a test of the release");
    // The user locks app while the switch is engaged.
    t.settings.update({ feast: { eatLocked: ["app"] } });
    const changes = () =>
      t.heart.events.after(0, 1_000).flatMap((s) => (s.event?.kind === "eat.changed" ? [s.event] : []));
    const before = changes().length;
    expect(t.heart.safety.release(null)).toContain("Kill switch released globally");
    expect(t.heart.economy.eatState("web").state).toBe("eating");
    // The switch leaves eat rows as they were; a locked project takes no slot and its eat ends at the next finish.
    expect(t.heart.economy.hungry("app")).toBe(false);
    // The log holds only what happened: no eat of app turned on.
    expect(
      changes()
        .slice(before)
        .filter((e) => e.project === "app" && e.data.state === "eating"),
    ).toEqual([]);
  });
});
