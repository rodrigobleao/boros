import { Card, type CardStatus, type LoggedEvent } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, newCard, report, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

type Env = ReturnType<typeof setup>;
type Change = { card: string; from: CardStatus | null; to: CardStatus };

const stored = (id: string, extra: Partial<Card>): Card =>
  Card.parse({ ...newCard(id), project: "app", createdAt: "2026-12-05T00:00:00Z", ...extra });

const events = (env: Env): LoggedEvent[] =>
  env.heart.events.after(0, 1_000).flatMap((s) => (s.event ? [s.event] : []));

const changes = (env: Env): Change[] =>
  events(env).flatMap((e) =>
    e.kind === "card.status_changed" ? [{ card: e.card ?? "", from: e.data.from, to: e.data.to }] : [],
  );

/** The statuses boros writes to the card storage, one entry per move: what the events must tell. */
function moves(env: Env): Change[] {
  const seen: Change[] = [];
  const write = env.backend.setStatus.bind(env.backend);
  env.backend.setStatus = async (project, card, status) => {
    const from = env.backend.cards.get(`${project.slug}/${card.id}`)?.status ?? null;
    await write(project, card, status);
    if (from !== status) seen.push({ card: card.id, from, to: status });
  };
  return seen;
}

/** What promoting a backlog card has to say about it. */
const PLAN = { writeScope: ["src/**"], acceptance: ["it works"], tokenBudget: 100_000, risk: "low" };

/** A heart whose head creates `card`, whose reviewer approves and whose fang writes `src/feature.ts`. */
function planned(card: ReturnType<typeof newCard>): Env {
  return setup({
    respond: (opts) => {
      if (opts.level === "planner")
        return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [card] })}\n\`\`\``;
      return opts.level === "investigator" ? approve : report("done");
    },
    writes: { "src/feature.ts": "export const feature = 1;\n" },
  });
}

async function bite(env: Env): Promise<void> {
  await createCards(env.heart, []);
  await env.heart.command("app", "bite");
  await env.heart.idle();
}

describe("card status events", () => {
  it("records each status change of a card run through to its merge, once", async () => {
    const env = planned(newCard("APP-1"));
    const written = moves(env);
    await bite(env);

    expect(changes(env)).toEqual(written);
    expect(changes(env).map((c) => c.to)).toEqual(["in_progress", "review", "done"]);
  });

  it("records one event when a run stops its card", async () => {
    const env = planned(newCard("APP-1", { writeScope: ["docs/**"] }));
    const written = moves(env);
    await bite(env);

    expect(changes(env)).toEqual(written);
    expect(changes(env).filter((c) => c.to === "blocked")).toHaveLength(1);
  });

  it("records the promotion of a backlog card", async () => {
    const env = setup({
      respond: () =>
        `\`\`\`boros-action\n${JSON.stringify({ action: "promote_card", card: "APP-1", fields: PLAN })}\n\`\`\``,
    });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(project, stored("APP-1", { status: "backlog" }));
    await createCards(env.heart, []);

    expect(changes(env)).toEqual([{ card: "APP-1", from: "backlog", to: "ready" }]);
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("ready");
  });

  it("records one event when two calls make the same change at once", async () => {
    const env = setup({});
    const project = env.heart.projects.get("app");
    const card = await env.backend.createCard(project, stored("APP-1", { status: "ready" }));
    await env.heart.cards(project);

    await Promise.all([
      env.heart.setCardStatus(project, card, "blocked"),
      env.heart.setCardStatus(project, card, "blocked"),
    ]);

    expect(changes(env)).toEqual([{ card: "APP-1", from: "ready", to: "blocked" }]);
  });

  it("records nothing for a card already in the status", async () => {
    const env = setup({});
    const project = env.heart.projects.get("app");
    const card = await env.backend.createCard(project, stored("APP-1", { status: "ready" }));
    await env.heart.cards(project);

    await env.heart.setCardStatus(project, card, "ready");

    expect(changes(env)).toEqual([]);
  });

  it("keeps the cached status when its event cannot be written", async () => {
    const env = setup({});
    const project = env.heart.projects.get("app");
    const card = await env.backend.createCard(project, stored("APP-1", { status: "ready" }));
    await env.heart.cards(project);
    env.heart.events.append = () => {
      throw new Error("disk full");
    };

    await expect(env.heart.setCardStatus(project, card, "blocked")).rejects.toThrow("disk full");

    expect(env.heart.cachedCard("app", "APP-1")?.status).toBe("ready");
  });
});
