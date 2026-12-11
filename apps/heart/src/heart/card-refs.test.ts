import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, chatSays, newCard, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

describe("card references in dependsOn (HEART-141)", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;

  /**
   * Cards read under their issue reference: web#12 (old id WEB-3, blocked), api#12 (Ready, so a bare #12 is
   * ambiguous), web#7 (old id WEB-7, in the backlog) and web#8 (Ready, still depending on the old id WEB-3).
   */
  async function withIssueCards() {
    let next = "ok";
    const env = setup({
      respond: (opts) => {
        if (opts.level === "planner") {
          const answer = next;
          next = "ok";
          return answer;
        }
        return approve;
      },
    });
    const project = env.heart.projects.get("app");
    const make = (id: string, extra: Partial<Card>) =>
      env.backend.createCard(
        project,
        Card.parse({ ...newCard(id), project: "app", createdAt: "2026-12-11T00:00:00Z", ...extra }),
      );
    await make("web#12", { alias: "WEB-3", status: "blocked" });
    await make("api#12", { repo: "api", status: "ready" });
    await make("web#7", { alias: "WEB-7", status: "backlog", backlog: "near-term", description: "Idea." });
    await make("web#8", { status: "ready", dependsOn: ["WEB-3"] });
    const head = env.heart.head("app");
    const say = async (action: unknown) => {
      next = block(action);
      await env.heart.chat(head.id, "do it");
    };
    const card = (id: string) => env.backend.cards.get(`app/${id}`);
    const says = (text: string) => chatSays(env.heart, head.id, text);
    return { ...env, project, head, say, card, says };
  }

  it("updates a card's dependencies named by old id and #<number> to the cards' ids", async () => {
    const t = await withIssueCards();
    await t.say({
      action: "update_card",
      card: "web#8",
      reason: "order",
      changes: { dependsOn: ["WEB-3", "#7"] },
    });
    expect(t.card("web#8")?.dependsOn).toEqual(["web#12", "web#7"]);
  });

  it("promotes a backlog card with a dependency named by #<number>", async () => {
    const t = await withIssueCards();
    await t.say({
      action: "promote_card",
      card: "web#7",
      fields: {
        writeScope: ["src/**"],
        acceptance: ["it works"],
        tokenBudget: 1000,
        risk: "low",
        dependsOn: ["#8"],
      },
    });
    expect(t.card("web#7")).toMatchObject({ status: "ready", dependsOn: ["web#8"] });
  });

  it("creates a card whose dependency names an existing card by its old id", async () => {
    const t = await withIssueCards();
    await t.say({ action: "create_cards", cards: [newCard("WEB-?1", { dependsOn: ["WEB-7", "web#8"] })] });
    const seeded = ["web#12", "api#12", "web#7", "web#8"];
    const created = [...t.backend.cards.values()].find((c) => !seeded.includes(c.id));
    expect(created?.dependsOn).toEqual(["web#7", "web#8"]);
  });

  it("reads a stored dependency on an old id as one on the card's issue reference", async () => {
    const t = await withIssueCards();
    const cards = await t.heart.cards(t.project);
    expect(cards.find((c) => c.id === "web#8")?.dependsOn).toEqual(["web#12"]);
  });

  it("reads stored dependencies on #<number> and repo#<number> as the cards' ids, an ambiguous one as written", async () => {
    const t = await withIssueCards();
    await t.backend.createCard(
      t.project,
      Card.parse({
        ...newCard("web#9"),
        project: "app",
        createdAt: "2026-12-11T00:00:00Z",
        status: "ready",
        dependsOn: ["#7", "api#12", "#12"],
      }),
    );
    const cards = await t.heart.cards(t.project);
    expect(cards.find((c) => c.id === "web#9")?.dependsOn).toEqual(["web#7", "api#12", "#12"]);
  });

  it("rejects an ambiguous dependency with a reason", async () => {
    const t = await withIssueCards();
    await t.say({ action: "update_card", card: "web#8", reason: "order", changes: { dependsOn: ["#12"] } });
    expect(t.says("dependsOn #12: #12 is ambiguous")).toBe(true);
    expect(t.card("web#8")?.dependsOn).toEqual(["WEB-3"]);
  });

  it("rejects an unknown dependency with a reason", async () => {
    const t = await withIssueCards();
    await t.say({ action: "update_card", card: "web#8", reason: "x", changes: { dependsOn: ["web#99"] } });
    expect(t.says("web#8 depends on web#99 (no such card)")).toBe(true);
  });
});
