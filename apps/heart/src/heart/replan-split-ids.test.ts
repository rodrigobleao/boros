import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart, until } from "../../test/heart-setup";

afterEach(stopHeart);

const files = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => `src/mod/f${String(i + from).padStart(2, "0")}.ts`);

/** A heart whose replan sessions answer with `pieces` (none: a split that cannot be saved) and whose fangs block. */
function heartWith(pieces: unknown[] = []) {
  const fangs: string[] = [];
  let replans = 0;
  const t = setup({
    respond: (opts) => {
      if (opts.instructions.includes("You are the boros replanner")) {
        replans++;
        return `\`\`\`boros-replan\n${JSON.stringify({ pieces })}\n\`\`\``;
      }
      if (opts.level === "planner" || opts.level === "investigator") return "ok";
      fangs.push(opts.cwd ?? "");
      return report("blocked");
    },
  });
  t.settings.update({ scheduler: { scopeCap: 3 } });
  const project = t.heart.projects.get("app");
  const put = (c: Partial<Card> & { id: string }) =>
    t.backend.createCard(
      project,
      Card.parse({
        ...newCard(c.id),
        project: "app",
        status: "ready",
        createdAt: "2026-01-01T00:00:00Z",
        ...c,
      }),
    );
  return { ...t, project, put, fangs, replans: () => replans };
}

describe("splitting a card over the scope cap (FIX-1152)", () => {
  it("gives the pieces free ids when card_ids already holds ids a split would pick", async () => {
    const t = heartWith([
      { title: "One", acceptance: ["one"], writeScope: files(0, 2) },
      { title: "Two", acceptance: ["two"], writeScope: files(2, 4) },
      { title: "Three", acceptance: ["three"], writeScope: files(4, 6) },
    ]);
    // A card named by its issue (ADR 0035), and ids an earlier split reserved.
    const card = await t.put({ id: "web#3", type: "fix", writeScope: files(0, 6) });
    t.db.run("INSERT INTO card_ids (project, id) VALUES ('app', 'FIX-1'), ('app', 'FIX-2')");

    const r = await t.heart.replan(t.project, card, "too wide");

    expect(r.ok).toBe(true);
    const ids = r.ok ? r.pieces.map((p) => p.id) : [];
    expect(ids).toEqual(["web#3", "FIX-3", "FIX-4"]);
    expect(t.backend.cards.get("app/FIX-4")).toMatchObject({ title: "Three", dependsOn: ["FIX-3"] });
  });

  it("gives the pieces real ids when the session numbers them with placeholder ids", async () => {
    const t = heartWith([
      { id: "FIX-?", title: "One", acceptance: ["one"], writeScope: files(0, 2) },
      { id: "FIX-?1", title: "Two", acceptance: ["two"], writeScope: files(2, 4) },
      { id: "new-1", title: "Three", acceptance: ["three"], writeScope: files(4, 6) },
    ]);
    const card = await t.put({ id: "web#3", type: "fix", writeScope: files(0, 6) });

    const r = await t.heart.replan(t.project, card, "too wide");

    expect(r.ok).toBe(true);
    const ids = r.ok ? r.pieces.map((p) => p.id) : [];
    expect(ids).toEqual(["web#3", "FIX-1", "FIX-2"]);
  });

  it("does not start a card whose split failed, and tells the head once", async () => {
    const t = heartWith();
    await t.put({ id: "APP-1", writeScope: files(0, 4) });
    const head = t.heart.head("app");
    const told = () =>
      t.heart.sessions.messages(head.id).filter((m) => m.text.includes("APP-1 could not be split")).length;

    await t.heart.command("app", "eat");
    await until(() => told() > 0, 5_000);
    for (let i = 0; i < 3; i++) {
      await t.heart.idle();
      t.heart.economy.setEat("app", "eating", null);
      await t.heart.tick();
    }
    await t.heart.idle();

    expect(t.fangs).toEqual([]);
    expect(t.backend.cards.get("app/APP-1")).toMatchObject({ status: "ready", writeScope: files(0, 4) });
    expect(t.heart.splitHeld("app", { id: "APP-1", writeScope: files(0, 4) })).toBe(true);
    expect(told()).toBe(1);
    // One replan attempt (the session's own retry included), never asked again for the same scope.
    expect(t.replans()).toBe(2);
  });

  it("starts a card whose replan answers one piece, never telling the head it could not be split (boros#1703)", async () => {
    const t = heartWith([{ title: "Whole", acceptance: ["all"], writeScope: files(0, 4) }]);
    await t.put({ id: "APP-1", writeScope: files(0, 4) });
    const notes: string[] = [];
    const note = t.heart.noteForHead.bind(t.heart);
    t.heart.noteForHead = (...args: Parameters<typeof note>) => {
      notes.push(args[1]);
      return note(...args);
    };
    const said = (text: string) => notes.filter((n) => n.includes(text)).length;

    await t.heart.command("app", "eat");
    await until(() => t.fangs.length > 0, 10_000);
    await t.heart.idle();

    expect(said("could not be split")).toBe(0);
    expect(said("APP-1 starts above scheduler.scopeCap")).toBeGreaterThan(0);
    expect(t.heart.splitHeld("app", { id: "APP-1", writeScope: files(0, 4) })).toBe(false);
  });
});
