import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { chatSays, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { fakeHistory } from "../scheduler/scope-refresh-testing";
import { useScopeHistory } from "./card-changes";

afterEach(stopHeart);

const files = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => `src/mod/f${String(i + from).padStart(2, "0")}.ts`);
const action = (a: unknown) => `\`\`\`boros-action\n${JSON.stringify(a)}\n\`\`\``;

/** A heart whose head answers each chat with `next`, whose replan sessions split as `split` says. */
function heartWith(split: unknown[] = []) {
  let next = "ok";
  const fangs: string[] = [];
  const replans: string[] = [];
  const t = setup({
    respond: (opts, input) => {
      if (opts.instructions.includes("You are the boros replanner")) {
        replans.push(input);
        return `\`\`\`boros-replan\n${JSON.stringify({ pieces: split })}\n\`\`\``;
      }
      if (opts.level === "planner") return next;
      if (opts.level === "investigator") return "ok";
      fangs.push(`${opts.instructions}\n${input}`);
      return report("blocked");
    },
  });
  const project = t.heart.projects.get("app");
  const head = t.heart.head("app");
  const say = async (text: string) => {
    next = text;
    await t.heart.chat(head.id, "do it");
  };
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
  return { ...t, project, head, say, put, fangs, replans };
}

describe("the write scope cap (HEART-114)", () => {
  it("refuses create_cards with a card above scheduler.scopeCap, naming the cap and the count", async () => {
    const t = heartWith();
    await t.say(action({ action: "create_cards", cards: [newCard("APP-1", { writeScope: files(0, 21) })] }));
    expect(t.backend.cards.get("app/APP-1")).toBeUndefined();
    expect(chatSays(t.heart, t.head.id, "has 21 entries, above scheduler.scopeCap (20)")).toBe(true);
  });

  it("refuses promote_card with a scope above the cap", async () => {
    const t = heartWith();
    await t.put({ id: "APP-1", status: "backlog", backlog: "near-term", writeScope: [], acceptance: [] });
    t.settings.update({ scheduler: { scopeCap: 3 } });
    await t.say(
      action({
        action: "promote_card",
        card: "APP-1",
        fields: { writeScope: files(0, 4), acceptance: ["works"], tokenBudget: 100000, risk: "low" },
      }),
    );
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("backlog");
    expect(chatSays(t.heart, t.head.id, "has 4 entries, above scheduler.scopeCap (3)")).toBe(true);
  });

  it("splits a Ready card above the cap before it starts; the pieces start in order", async () => {
    const t = heartWith([
      { title: "First half", acceptance: ["one"], writeScope: files(0, 2) },
      { title: "Second half", acceptance: ["two"], writeScope: files(2, 4) },
    ]);
    t.settings.update({ scheduler: { scopeCap: 3 } });
    await t.put({ id: "APP-1", writeScope: files(0, 4) });
    await t.put({ id: "APP-5", dependsOn: ["APP-1"], writeScope: ["docs/a.md"] });

    // One eat: it stays on while the card is split, and the first piece starts right after.
    await t.heart.command("app", "eat");
    await until(() => t.fangs.length > 0, 5_000);

    expect(t.replans[0]).toContain("at most 3 entries");
    expect(t.backend.cards.get("app/APP-1")).toMatchObject({ title: "First half", writeScope: files(0, 2) });
    expect(t.backend.cards.get("app/APP-6")).toMatchObject({ title: "Second half", dependsOn: ["APP-1"] });
    expect(t.backend.cards.get("app/APP-5")?.dependsOn).toEqual(["APP-6"]);
    expect(t.fangs[0]).toContain("APP-1: First half");
    // The second piece's files are not the first piece's to write; its brief names them only as its sibling's (FIX-222).
    const scopeLine = t.fangs[0]?.split("\n").find((l) => l.startsWith("- Write scope:"));
    expect(scopeLine).toBe(`- Write scope: ${files(0, 2).join(", ")}`);
    expect(t.fangs[0]).toContain(`- APP-6: ${files(2, 4).join(", ")}`);
    expect(t.fangs).toHaveLength(1);
  });
});

describe("expanded write scopes are narrowed (HEART-114)", () => {
  it("narrows a Ready card's scope to the successors it names, audits it and moves its lease", async () => {
    const t = heartWith();
    const members = ["src/heart/a.ts", "src/heart/b.ts", "src/heart/c.ts"];
    useScopeHistory(t.heart, async () => fakeHistory({ "src/heart.ts": { kind: "split", into: members } }));
    await t.put({
      id: "APP-1",
      acceptance: ["b.ts gains a method"],
      writeScope: ["src/heart.ts", ...members, "docs/x.md"],
    });
    t.db.run(
      "INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', 'APP-1', '[]', '2026-01-01')",
    );

    await t.heart.refreshScopes(t.project, await t.heart.cards(t.project));

    const scope = ["src/heart.ts", "src/heart/b.ts", "docs/x.md"];
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(scope);
    const lease = t.db.get<{ scopes: string }>("SELECT scopes FROM leases WHERE card_id = 'APP-1'");
    expect(JSON.parse(lease?.scopes ?? "[]").map((s: { glob: string }) => s.glob)).toEqual(scope);
    expect(t.heart.undoLog.list("app").map((e) => e.summary)).toEqual([
      expect.stringContaining("src/heart/**: narrowed to what the card names, src/heart/b.ts"),
    ]);
  });
});
