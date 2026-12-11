import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, chatSays, newCard, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

describe("card references in head actions, dependencies and commands (HEART-141)", () => {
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

  it("retries a card named by its old id", async () => {
    const t = await withIssueCards();
    await t.say({ action: "retry_card", card: "WEB-3", reason: "flaky" });
    expect(t.card("web#12")?.status).toBe("ready");
  });

  it("cancels a card named by repo#<number>", async () => {
    const t = await withIssueCards();
    await t.say({ action: "cancel_card", card: "api#12", reason: "not needed" });
    expect(t.card("api#12")?.status).toBe("cancelled");
    expect(t.card("web#12")?.status).toBe("blocked");
  });

  it("updates a card named by #<number>, its dependencies named by old id and #<number>", async () => {
    const t = await withIssueCards();
    await t.say({
      action: "update_card",
      card: "#8",
      reason: "order",
      changes: { dependsOn: ["WEB-3", "#7"] },
    });
    expect(t.card("web#8")?.dependsOn).toEqual(["web#12", "web#7"]);
  });

  it("promotes a backlog card named by its old id, with a dependency named by #<number>", async () => {
    const t = await withIssueCards();
    await t.say({
      action: "promote_card",
      card: "WEB-7",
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

  it("answers the fang of a card named by #<number> or its old id", async () => {
    const t = await withIssueCards();
    for (const ref of ["#7", "web#7", "WEB-7"])
      expect(
        await t.heart.resolveActionCards("app", { action: "reply_fang", card: ref, text: "go" }),
      ).toEqual({
        action: "reply_fang",
        card: "web#7",
        text: "go",
      });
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

  it("bites a card named by its old id, and refuses an ambiguous #<number>", async () => {
    const t = await withIssueCards();
    const ambiguous = await t.heart.bite("app", "#12");
    expect(ambiguous).toMatchObject({ outcome: "refused", card: null });
    expect(ambiguous.text).toContain("#12 is ambiguous: web#12 and api#12; name the repository (repo#12)");
    expect((await t.heart.bite("app", "WEB-3")).card).toBe("web#12");
  });

  it("rejects a bare #<number> that two repositories have, with a reason", async () => {
    const t = await withIssueCards();
    await t.say({ action: "cancel_card", card: "#12", reason: "which one?" });
    expect(t.says("#12 is ambiguous: web#12 and api#12; name the repository (repo#12)")).toBe(true);
    expect(t.card("web#12")?.status).toBe("blocked");
    expect(t.card("api#12")?.status).toBe("ready");
  });

  it("rejects an ambiguous dependency with a reason", async () => {
    const t = await withIssueCards();
    await t.say({ action: "update_card", card: "web#8", reason: "order", changes: { dependsOn: ["#12"] } });
    expect(t.says("dependsOn #12: #12 is ambiguous")).toBe(true);
    expect(t.card("web#8")?.dependsOn).toEqual(["WEB-3"]);
  });

  it("rejects an unknown reference with a reason", async () => {
    const t = await withIssueCards();
    await t.say({ action: "retry_card", card: "#99", reason: "x" });
    expect(t.says("app has no card #99")).toBe(true);
    await t.say({ action: "update_card", card: "web#8", reason: "x", changes: { dependsOn: ["web#99"] } });
    expect(t.says("web#8 depends on web#99 (no such card)")).toBe(true);
  });

  it("refuses set_priority naming one card twice under two references", async () => {
    const t = await withIssueCards();
    await t.say({
      action: "set_priority",
      reason: "x",
      cards: [
        { card: "#7", priority: "high" },
        { card: "WEB-7", priority: "low" },
      ],
    });
    expect(t.says("set_priority changed nothing: web#7 named twice")).toBe(true);
  });
});
