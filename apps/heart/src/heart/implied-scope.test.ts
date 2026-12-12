import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
const replanBlock = (pieces: unknown[]) =>
  `The split.\n\n\`\`\`boros-replan\n${JSON.stringify({ pieces })}\n\`\`\``;

/** A heart whose head answers each message with `next`, and whose replan session answers with `pieces`. */
function head(pieces: unknown[] = []) {
  let next = "ok";
  const t = setup({
    respond: (opts, text) => {
      if (text.startsWith("Split ")) return replanBlock(pieces);
      if (opts.level === "planner") {
        const answer = next;
        next = "ok";
        return answer;
      }
      if (opts.level === "investigator") return approve;
      return report("done", { lessons: [] });
    },
  });
  const session = t.heart.head("app");
  const say = async (action: unknown) => {
    next = block(action);
    await t.heart.chat(session.id, "do it");
  };
  const chat = () =>
    t.heart.sessions
      .messages(session.id)
      .filter((m) => m.role === "system")
      .map((m) => m.text);
  const card = (id: string) => t.backend.cards.get(`app/${id}`);
  return { ...t, say, chat, card };
}

describe("create_cards and the implied write scope (FIX-229)", () => {
  it("adds the changelog fragment of a card that touches brain/, under its assigned id", async () => {
    const t = head();
    await t.say({ action: "create_cards", cards: [newCard("APP-?1", { writeScope: ["brain/head.md"] })] });
    expect(t.card("APP-1")?.writeScope).toEqual(["brain/head.md", "brain/changelog.d/APP-1.md"]);
  });

  it("replaces id placeholders in the write scope, as in the rest of the card", async () => {
    const t = head();
    await t.say({
      action: "create_cards",
      cards: [
        newCard("APP-?1", {
          title: "Card APP-?1",
          writeScope: ["brain/head.md", "brain/changelog.d/APP-?1.md"],
          acceptance: ["APP-?1 works"],
        }),
        newCard("APP-?2", { title: "After APP-?1", writeScope: ["notes/APP-?1.md"], dependsOn: ["APP-?1"] }),
      ],
    });
    expect(t.card("APP-1")).toMatchObject({
      title: "Card APP-1",
      writeScope: ["brain/head.md", "brain/changelog.d/APP-1.md"],
      acceptance: ["APP-1 works"],
    });
    expect(t.card("APP-2")).toMatchObject({ dependsOn: ["APP-1"], writeScope: ["notes/APP-1.md"] });
  });

  it("does not count implied entries toward scheduler.scopeCap", async () => {
    const t = head();
    t.settings.update({ scheduler: { scopeCap: 2 } });
    await t.say({
      action: "create_cards",
      cards: [newCard("APP-?1", { writeScope: ["src/a.ts", "src/b.ts"] })],
    });
    expect(t.card("APP-1")?.writeScope).toEqual(["src/a.ts", "src/b.ts", "src/a.test.ts", "src/b.test.ts"]);
  });

  it("refuses cards whose dependencies form a cycle, and creates none of them", async () => {
    const t = head();
    await t.say({
      action: "create_cards",
      cards: [
        newCard("APP-?1", { dependsOn: ["APP-?2"] }),
        newCard("APP-?2", { title: "Other", dependsOn: ["APP-?1"] }),
      ],
    });
    expect(t.card("APP-1")).toBeUndefined();
    expect(t.card("APP-2")).toBeUndefined();
    expect(t.chat().some((m) => m.includes("is a dependency cycle"))).toBe(true);
  });

  it("refuses an update_card dependency that would close a cycle", async () => {
    const t = head();
    await t.say({
      action: "create_cards",
      cards: [newCard("APP-1"), newCard("APP-2", { title: "Other", dependsOn: ["APP-1"] })],
    });
    await t.say({ action: "update_card", card: "APP-1", changes: { dependsOn: ["APP-2"] }, reason: "order" });
    expect(t.card("APP-1")?.dependsOn).toEqual([]);
    expect(t.chat().some((m) => m.includes("APP-1 → APP-2 → APP-1 is a dependency cycle"))).toBe(true);
  });
});

describe("promote_card and the implied write scope (FIX-229)", () => {
  it("adds the migrations registry to a promoted card that adds a migration", async () => {
    const t = head();
    await t.say({
      action: "create_cards",
      cards: [
        {
          id: "APP-1",
          title: "Idea",
          repo: "web",
          type: "feat",
          description: "A table.",
          backlog: "near-term",
        },
      ],
    });
    await t.say({
      action: "promote_card",
      card: "APP-1",
      fields: {
        writeScope: ["apps/heart/src/db/migrations/*-events.ts"],
        acceptance: ["it works"],
        tokenBudget: 100000,
        risk: "low",
      },
    });
    expect(t.card("APP-1")).toMatchObject({
      status: "ready",
      writeScope: ["apps/heart/src/db/migrations/*-events.ts", "apps/heart/src/db/migrations.ts"],
    });
  });
});

describe("the replan and the implied write scope (FIX-229)", () => {
  it("gives each piece its implied files under its own id and replaces the pieces' placeholders", async () => {
    const t = head([
      { title: "Piece APP-?1", acceptance: ["a"], writeScope: ["brain/a.md", "brain/changelog.d/APP-?1.md"] },
      { title: "Piece after APP-?1", acceptance: ["b"], writeScope: ["brain/b.md"] },
    ]);
    const project = t.heart.projects.get("app");
    const card = await t.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1", { writeScope: ["brain/**"] }),
        project: "app",
        status: "ready",
        createdAt: "2026-12-12T00:00:00Z",
      }),
    );
    const split = await t.heart.replan(project, card, "too wide");
    expect(split.ok).toBe(true);
    expect(t.card("APP-1")).toMatchObject({
      title: "Piece APP-1",
      writeScope: ["brain/a.md", "brain/changelog.d/APP-1.md"],
    });
    expect(t.card("APP-2")).toMatchObject({
      title: "Piece after APP-1",
      dependsOn: ["APP-1"],
      writeScope: ["brain/b.md", "brain/changelog.d/APP-2.md"],
    });
  });

  it("gives a piece no implied file the split card's scope does not cover", async () => {
    const t = head([
      { title: "First", acceptance: ["a"], writeScope: ["src/a.ts"] },
      { title: "Second", acceptance: ["b"], writeScope: ["src/b.ts"] },
    ]);
    const project = t.heart.projects.get("app");
    const card = await t.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1", { writeScope: ["src/a.ts", "src/b.ts", "src/b.test.ts"] }),
        project: "app",
        status: "ready",
        createdAt: "2026-12-12T00:00:00Z",
      }),
    );
    const split = await t.heart.replan(project, card, "too wide");
    expect(split.ok).toBe(true);
    expect(t.card("APP-1")?.writeScope).toEqual(["src/a.ts"]);
    expect(t.card("APP-2")?.writeScope).toEqual(["src/b.ts", "src/b.test.ts"]);
  });

  it("refuses a piece that lists an implied file the split card's scope does not cover", async () => {
    const t = head([
      { title: "First", acceptance: ["a"], writeScope: ["src/a.ts"] },
      { title: "Second", acceptance: ["b"], writeScope: ["src/b.ts", "src/b.test.ts"] },
    ]);
    const project = t.heart.projects.get("app");
    const card = await t.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1", { writeScope: ["src/a.ts", "src/b.ts"] }),
        project: "app",
        status: "ready",
        createdAt: "2026-12-12T00:00:00Z",
      }),
    );
    const split = await t.heart.replan(project, card, "too wide");
    expect(split).toMatchObject({ ok: false, reason: expect.stringContaining("src/b.test.ts") });
    expect(t.card("APP-1")?.writeScope).toEqual(["src/a.ts", "src/b.ts"]);
    expect(t.card("APP-2")).toBeUndefined();
  });
});
