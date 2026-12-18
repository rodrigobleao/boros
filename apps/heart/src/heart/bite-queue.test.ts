import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, replaceHeart, report, setup, stopHeart, until } from "../../test/heart-setup";
import { Heart } from "../heart";

afterEach(stopHeart);

/**
 * A heart with Ready cards, each with its own write scope, created in the order given (the eat picks the first one
 * first). Fangs end their card blocked at once; `started` lists the cards whose fang ran, in order.
 */
async function queueSetup(cards: Array<Partial<Card> & { id: string }>) {
  const started: string[] = [];
  const t = setup({
    respond: (opts) => {
      if (opts.level !== "executor") return "ok";
      const id = cards.map((c) => c.id).find((c) => opts.cwd?.endsWith(c));
      if (id && !started.includes(id)) started.push(id);
      return report("blocked", { summary: "stop here" });
    },
  });
  const project = t.heart.projects.get("app");
  for (const [i, c] of cards.entries())
    await t.backend.createCard(
      project,
      Card.parse({
        ...newCard(c.id),
        writeScope: [`src/${c.id}/**`],
        project: "app",
        status: "ready",
        createdAt: `2026-12-0${i + 1}T00:00:00Z`,
        ...c,
      }),
    );
  const queued = (h: Heart = t.heart) => h.biteQueue.list().map((e) => e.card);
  return { ...t, project, started, queued };
}

describe("a bite answers started, refused or deferred (FIX-69)", () => {
  it("resumes interrupted features and honors a deferred named bite during an SLO hold", async () => {
    const t = await queueSetup(["APP-1", "APP-2", "APP-3"].map((id) => ({ id, type: "feat" as const })));
    t.heart.budgetOf = () => ({ burned: ["board"] });
    t.heart.updater.holding = () => true;
    expect((await t.heart.bite("app", "APP-2")).outcome).toBe("deferred");
    t.heart.updater.holding = () => false;
    const cards = await t.heart.cards(t.project);
    const by = new Map([["app", cards]]);
    // Features yield to fixes, never stop (boros#1399): with only features Ready, one runs within slo.burnFeatureSlots.
    expect(t.heart.pick(cards, () => true)?.id).toBe("APP-1");
    t.heart.saveResumeList(["app/APP-1"]);
    await t.heart.resumeRecovered([t.project], by, 2);
    await t.heart.startQueued([t.project], by, 2);
    await t.heart.idle();
    expect(t.started.sort()).toEqual(["APP-1", "APP-2"]);
  });

  it("starts a card that can start", async () => {
    const t = await queueSetup([{ id: "APP-1" }]);
    const answer = await t.heart.bite("app", "APP-1");
    expect(answer).toMatchObject({ outcome: "started", card: "APP-1", startsWhen: null, startsAt: null });
    expect(answer.text).toMatch(/^Next: APP-1 /);
    expect(t.queued()).toEqual([]);
    await t.heart.idle();
    expect(t.started).toEqual(["APP-1"]);
  });

  it("refuses a card that is not Ready, with what to do, and queues nothing", async () => {
    const t = await queueSetup([{ id: "APP-1", status: "blocked" }]);
    const answer = await t.heart.bite("app", "APP-1");
    expect(answer).toMatchObject({ outcome: "refused", card: "APP-1", startsWhen: null });
    expect(answer.text).toContain("Retry it (`boros retry APP-1`)");
    expect(t.queued()).toEqual([]);
    expect((await t.heart.bite("app", "APP-9")).outcome).toBe("refused");
  });

  it("defers a card during an update drain, 'after the update restart', and queues it", async () => {
    const t = await queueSetup([{ id: "APP-1" }]);
    t.heart.updater.holding = () => true;
    const answer = await t.heart.bite("app", "APP-1");
    expect(answer).toMatchObject({
      outcome: "deferred",
      card: "APP-1",
      startsWhen: "after the update restart",
    });
    expect(answer.text).toContain("after the update restart");
    expect(t.heart.runningCards()).toEqual([]);
    expect(t.heart.biteQueue.list()).toEqual([
      expect.objectContaining({
        project: "app",
        card: "APP-1",
        source: "bite",
        startsWhen: "after the update restart",
      }),
    ]);
    // The command's text is the same answer.
    expect(await t.heart.command("app", "bite", "APP-1")).toContain("after the update restart");
    expect(t.queued()).toEqual(["APP-1"]);
  });

  it("defers a card that waits for another one, with what it waits for", async () => {
    const t = await queueSetup([{ id: "APP-1" }, { id: "APP-2", dependsOn: ["APP-1"] }]);
    const answer = await t.heart.bite("app", "APP-2");
    expect(answer).toMatchObject({ outcome: "deferred", startsWhen: "once APP-1 is done" });
    expect(t.queued()).toEqual(["APP-2"]);
  });
});

describe("the persisted queue of cards waiting to start (FIX-69)", () => {
  it("starts the deferred cards after a restart, in their order, ahead of the eat's next pick", async () => {
    const t = await queueSetup([{ id: "APP-1" }, { id: "APP-2" }, { id: "APP-3" }]);
    t.settings.update({ scheduler: { maxAgents: 1 } });
    t.heart.updater.holding = () => true;
    for (const id of ["APP-3", "APP-2"]) expect((await t.heart.bite("app", id)).outcome).toBe("deferred");
    // A second bite keeps the card's place.
    await t.heart.bite("app", "APP-3");
    expect(t.queued()).toEqual(["APP-3", "APP-2"]);

    // The update restart: a new heart on the same database.
    t.heart.stop();
    const h = new Heart({ ...t.heart.d });
    replaceHeart(h);
    expect(t.queued(h)).toEqual(["APP-3", "APP-2"]);
    await h.recover();
    // Eating, the project would pick APP-1 (the oldest) first: the queue goes ahead, one card per free slot.
    await h.command("app", "eat");
    await until(() => t.started.length === 3);
    await h.idle();
    expect(t.started).toEqual(["APP-3", "APP-2", "APP-1"]);
    expect(t.queued(h)).toEqual([]);
  });

  it("drops an entry whose card left Ready while it waited", async () => {
    const t = await queueSetup([{ id: "APP-1" }, { id: "APP-2" }]);
    t.heart.updater.holding = () => true;
    await t.heart.bite("app", "APP-1");
    await t.heart.bite("app", "APP-2");
    const one = t.backend.cards.get("app/APP-1");
    if (!one) throw new Error("APP-1 is missing");
    await t.heart.setCardStatus(t.project, one, "cancelled");
    t.heart.stop();
    const h = new Heart({ ...t.heart.d });
    replaceHeart(h);
    await h.recover();
    await h.tick();
    await h.idle();
    expect(t.started).toEqual(["APP-2"]);
    expect(t.queued(h)).toEqual([]);
  });
});
