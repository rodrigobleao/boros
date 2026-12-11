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

describe("card references in head actions (HEART-152)", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;

  /** web#12 (old id WEB-3, blocked), api#12 (Ready: a bare #12 is ambiguous) and web#7 (old id WEB-7, backlog). */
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
    const head = env.heart.head("app");
    const say = async (action: unknown) => {
      next = block(action);
      await env.heart.chat(head.id, "do it");
    };
    const card = (id: string) => env.backend.cards.get(`app/${id}`);
    const says = (text: string) => chatSays(env.heart, head.id, text);
    return { ...env, say, card, says };
  }

  const promote = {
    writeScope: ["src/**"],
    acceptance: ["it works"],
    tokenBudget: 1000,
    risk: "low",
  };

  it.each(["WEB-3", "web#12"])("cancels the card named %s", async (ref) => {
    const t = await withIssueCards();
    await t.say({ action: "cancel_card", card: ref, reason: "not needed" });
    expect(t.card("web#12")?.status).toBe("cancelled");
    expect(t.card("api#12")?.status).toBe("ready");
  });

  it.each(["WEB-3", "web#12"])("retries the card named %s", async (ref) => {
    const t = await withIssueCards();
    await t.say({ action: "retry_card", card: ref, reason: "try again" });
    expect(t.card("web#12")?.status).toBe("ready");
  });

  it.each(["#7", "web#7", "WEB-7"])("updates the card named %s", async (ref) => {
    const t = await withIssueCards();
    await t.say({ action: "update_card", card: ref, reason: "clearer", changes: { title: "Renamed idea" } });
    expect(t.card("web#7")?.title).toBe("Renamed idea");
  });

  it.each(["#7", "web#7", "WEB-7"])("promotes the card named %s", async (ref) => {
    const t = await withIssueCards();
    await t.say({ action: "promote_card", card: ref, fields: promote });
    expect(t.card("web#7")?.status).toBe("ready");
  });

  it.each(["#7", "web#7", "WEB-7"])("answers the fang of the card named %s", async (ref) => {
    const t = await withIssueCards();
    await t.say({ action: "reply_fang", card: ref, text: "use sqlite" });
    expect(t.says("web#7 is not running: there is no fang to answer")).toBe(true);
  });

  it("rejects a bare #<number> two repositories have, with the reason", async () => {
    const t = await withIssueCards();
    await t.say({ action: "cancel_card", card: "#12", reason: "not needed" });
    expect(t.says("cancel_card #12: #12 is ambiguous")).toBe(true);
    expect(t.card("web#12")?.status).toBe("blocked");
    expect(t.card("api#12")?.status).toBe("ready");
  });

  it("rejects an unknown card reference, with the reason", async () => {
    const t = await withIssueCards();
    await t.say({ action: "retry_card", card: "web#99", reason: "try again" });
    expect(t.says("retry_card failed: app has no card web#99")).toBe(true);
  });
});
