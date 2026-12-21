import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, newCard, report, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

describe("the digest's idle Ready cards (boros#1553, ADR 0109)", () => {
  it("reports a Ready card a long-term backlog card holds once, naming that card and its lane", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    const project = t.heart.projects.get("app");
    const add = (id: string, extra: Partial<Card>) =>
      t.backend.createCard(
        project,
        Card.parse({
          ...newCard(id),
          project: "app",
          status: "ready",
          writeScope: [`src/${id}/**`],
          createdAt: "2026-12-01T00:00:00Z",
          ...extra,
        }),
      );
    await add("APP-1", { dependsOn: ["APP-3"] });
    await add("APP-2", { dependsOn: ["APP-4"] });
    await add("APP-3", { status: "backlog", backlog: "long-term" });
    await add("APP-4", { status: "backlog", backlog: "near-term", dependsOn: ["APP-3"] });
    await t.heart.cards(project);

    const { idle } = await t.heart.digestSources("app");
    const lines = idle.filter((l) => l.startsWith("APP-1"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("APP-1 waits for APP-3, a long-term backlog card");
    expect(idle.filter((l) => l.startsWith("APP-2"))).toEqual([
      expect.stringContaining("APP-2 waits for APP-3, a long-term backlog card"),
    ]);
  });

  /** A heart whose project `app` holds these cards, Ready unless given. */
  async function board(cards: Array<Partial<Card> & { id: string }>) {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    const project = t.heart.projects.get("app");
    for (const c of cards)
      await t.backend.createCard(
        project,
        Card.parse({
          ...newCard(c.id),
          project: "app",
          status: "ready",
          writeScope: [`src/${c.id}/**`],
          createdAt: "2026-12-01T00:00:00Z",
          ...c,
        }),
      );
    await t.heart.cards(project);
    return { ...t, project };
  }

  it("still names the long-term card after the tick promoted the near-term card between them", async () => {
    const t = await board([
      { id: "APP-1", dependsOn: ["APP-2"] },
      { id: "APP-2", status: "backlog", backlog: "near-term", dependsOn: ["APP-3"] },
      { id: "APP-3", status: "backlog", backlog: "long-term" },
    ]);
    t.settings.update({ scheduler: { wavePromoteAt: 0 } });
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    expect(t.backend.cards.get("app/APP-2")?.status).toBe("ready");
    expect(t.backend.cards.get("app/APP-3")?.status).toBe("backlog");

    const cards = await t.heart.cards(t.project);
    const { idle } = await t.heart.digestSources("app");
    for (const id of ["APP-1", "APP-2"])
      expect(idle.filter((l) => l.startsWith(id))).toEqual([
        expect.stringContaining(`${id} waits for APP-3, a long-term backlog card`),
      ]);
    // Neither keeps the eat, nor counts as idle work.
    expect(t.heart.heldUntil("app", cards)).toBeNull();
    expect(t.heart.economy.eatState("app").state).not.toBe("eating");
  });

  it("names the long-term card in the one line of a Ready card that also consumes an unproduced contract", async () => {
    const t = await board([
      { id: "APP-1", dependsOn: ["APP-2"], consumes: ["api"] },
      { id: "APP-2", status: "backlog", backlog: "long-term" },
    ]);
    const { idle } = await t.heart.digestSources("app");
    const lines = idle.filter((l) => l.startsWith("APP-1"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("APP-1 is skipped:");
    expect(lines[0]).toContain("api");
    expect(lines[0]).toContain("APP-1 waits for APP-2, a long-term backlog card");
  });
});

describe("the digest's spend line (boros#1703, ADR 0117)", () => {
  it("shows the cost per merged card grouped by review rounds, and the share of upkeep and rescue", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    const project = t.heart.projects.get("app");
    const at = t.heart.now().toISOString();
    for (const [id, version] of [
      ["APP-1", "v1"],
      ["APP-2", "v1"],
      ["APP-3", "v1"],
      ["APP-4", "lessons"],
      ["APP-5", "sweep"],
    ] as const)
      await t.backend.createCard(
        project,
        Card.parse({ ...newCard(id), project: "app", status: "done", version, createdAt: at }),
      );
    await t.heart.cards(project);
    // APP-5 is a sweep card; APP-4 (version "lessons") a lessons card.
    t.db.kvSet("sweep-area:app/APP-5", "app:docs");
    for (const id of ["APP-1", "APP-2", "APP-3"]) t.heart.digest.recordMerged("app", { id, title: id });
    t.db.kvSet("review-rounds:app/APP-1", "1");
    t.db.kvSet("review-rounds:app/APP-2", "3");
    t.db.kvSet("review-rounds:app/APP-3", "3");
    t.db.run(
      `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, started_at)
       VALUES ('rescue-1', 'app', 'fang', 'ended', 'APP-2 rescue round', 'APP-2', 'fake', 'reasoning', 'rescue', ?)`,
      at,
    );
    const call = (card: string, session: string, tokens: number, usd: number | null) =>
      t.db.run(
        `INSERT INTO llm_calls (semconv_version, at, provider, runtime, request_model, input_tokens, output_tokens,
           cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens, web_search_requests,
           project, card_id, session_id, phase, attempt, source, cost_usd, price_table_version)
         VALUES ('1', ?, 'fake', 'fake', 'm', ?, 0, 0, 0, 0, 0, 'app', ?, ?, 'fix', 1, 'test', ?, 'v1')`,
        at,
        tokens,
        card,
        session,
        usd,
      );
    call("APP-1", "fang-1", 100_000, 1);
    call("APP-2", "fang-2", 200_000, 2);
    call("APP-2", "rescue-1", 100_000, 3);
    call("APP-3", "fang-3", 300_000, 4);
    call("APP-4", "lessons-1", 200_000, null);
    call("APP-5", "sweep-1", 100_000, null);

    const { quota } = await t.heart.digestSources("app");
    const line = quota.find((l) => l.startsWith("Spend of the last 7 days"));
    expect(line).toBe(
      "Spend of the last 7 days: 1.0M tokens; merged cards by review rounds: 1 review round 1 card, 100k tokens ($1.00) each, 3 review rounds 2 cards, 300k tokens ($4.50) each; upkeep (lessons and sweep) 30%; rescue 10%",
    );
    expect((await t.heart.digestOf("app")).quota).toContain(line);
  });
});

describe("cards and actions that did not wait (boros#1594)", () => {
  it("runs a high-risk card and its action without waiting for the user, and lists both in the digest", async () => {
    const t = setup({
      respond: (o) => {
        if (o.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1", { risk: "high" })] })}\n\`\`\``;
        return o.level === "investigator" ? approve : report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    // Even a setting that names every risk level makes nothing wait: only an irreversible step does.
    t.settings.update({ quality: { approvalRisks: ["low", "medium", "high"] } });
    await createCards(t.heart, []);
    expect(t.heart.listPendingActions()).toEqual([]);
    await t.heart.command("app", "bite");
    await t.heart.idle();

    const card = t.backend.cards.get("app/APP-1");
    expect(card).toMatchObject({ risk: "high", status: "done" });
    expect(t.heart.runner.pendingApprovals()).toEqual([]);
    expect(t.heart.listPendingActions()).toEqual([]);
    expect(t.backend.prs.at(-1)).toMatchObject({ card: "APP-1", merged: true });

    const items = (await t.heart.digestOf("app")).items.filter(
      (i) => i.kind === "action" || i.kind === "merged",
    );
    expect(items.map((i) => [i.kind, i.ref])).toEqual([
      ["action", "U-1"],
      ["merged", "APP-1"],
    ]);
    expect(items[0]?.detail).toContain("risk high");
    expect(items[1]?.detail).toBe("risk high: merged without waiting for the user");
  });
});
