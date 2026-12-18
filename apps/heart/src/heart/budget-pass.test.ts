import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, replaceHeart, report, setup, stopHeart, until } from "../../test/heart-setup";
import { Heart } from "../heart";

afterEach(stopHeart);

const BURNED = { burned: ["board" as const] };

/**
 * A heart whose error budget is burned, with Ready feature cards (each with its own write scope) and a clock the test
 * moves. Every fang ends its card blocked (`fang_blocked`: one automatic retry, then the digest); `runs` counts the
 * fangs that ran, per card.
 */
async function burned(ids: string[]) {
  let clock = Date.parse("2026-12-18T12:00:00Z");
  const runs = new Map<string, number>();
  const t = setup(
    {
      respond: (opts) => {
        if (opts.level !== "executor") return "ok";
        const id = ids.find((c) => opts.cwd?.endsWith(c));
        if (id) runs.set(id, (runs.get(id) ?? 0) + 1);
        return report("blocked", { summary: "stop here" });
      },
    },
    undefined,
    { now: () => new Date(clock) },
  );
  t.heart.budgetOf = () => BURNED;
  const project = t.heart.projects.get("app");
  for (const [i, id] of ids.entries())
    await t.backend.createCard(
      project,
      Card.parse({
        ...newCard(id, { title: `Feature ${id}`, writeScope: [`src/${id}/**`] }),
        type: "feat",
        project: "app",
        status: "ready",
        createdAt: `2026-12-0${i + 1}T00:00:00Z`,
      }),
    );
  const card = async (id: string, h: Heart = t.heart): Promise<Card> => {
    const found = (await h.cards(project)).find((c) => c.id === id);
    if (!found) throw new Error(`${id} is missing`);
    return found;
  };
  /** Bite the card and wait until its run ends blocked. */
  const biteToBlocked = async (id: string) => {
    expect((await t.heart.bite("app", id)).outcome).toBe("started");
    await until(() => t.heart.cachedCard("app", id)?.status === "blocked");
    await t.heart.idle();
  };
  /** Move the clock past the pending retry and let the tick's due retries return the card to Ready. */
  const retryDue = async (id: string, h: Heart = t.heart) => {
    expect(h.recovery.pending("app", id)).toBe(true);
    clock += 10 * 60_000;
    await h.startDueRetries([project]);
    expect((await card(id, h)).status).toBe("ready");
  };
  return { ...t, project, runs, card, biteToBlocked, retryDue };
}

describe("a named bite's budget pass (boros#1351)", () => {
  /**
   * A Ready fix in the one free slot of an eating project: a feature without a pass yields to it, so the error budget
   * holds that feature (features yield to fixes, boros#1399).
   */
  const withFix = async (t: Awaited<ReturnType<typeof burned>>) => {
    await t.backend.createCard(
      t.project,
      Card.parse({
        ...newCard("APP-9", { title: "Fix APP-9", writeScope: ["src/APP-9/**"] }),
        type: "fix",
        project: "app",
        status: "ready",
        createdAt: "2026-12-09T00:00:00Z",
      }),
    );
    t.settings.update({ scheduler: { maxAgents: 1 } });
    t.heart.economy.setEat("app", "eating", null);
  };

  it("starts a bitten feature again on its automatic retry without a new bite", async () => {
    const t = await burned(["APP-1"]);
    await t.biteToBlocked("APP-1");
    await t.retryDue("APP-1");
    const cards = await t.heart.cards(t.project);
    expect(t.heart.pick(cards, () => true)?.id).toBe("APP-1");
    expect(t.heart.cardHold("app", await t.card("APP-1"))).toBeNull();
    // The eat starts it, with no bite.
    await t.heart.command("app", "eat");
    await until(() => (t.runs.get("APP-1") ?? 0) === 2);
    await t.heart.idle();
  });

  it("keeps a feature that was never started waiting on the error budget", async () => {
    const t = await burned(["APP-1", "APP-2"]);
    await t.biteToBlocked("APP-1");
    await t.retryDue("APP-1");
    await withFix(t);
    const cards = await t.heart.cards(t.project);
    // Only the bitten card may start: APP-2 waits on the error budget.
    expect(
      t.heart.pick(
        cards,
        () => true,
        (c) => c.id === "APP-2",
      ),
    ).toBeUndefined();
    expect(t.heart.cardHold("app", await t.card("APP-2"))).toMatch(/^error budget burned \(SLO board\)/);
  });

  it("names the retried bitten card's other hold, never the error budget", async () => {
    const t = await burned(["APP-1"]);
    await t.biteToBlocked("APP-1");
    await t.retryDue("APP-1");
    t.heart.updater.holding = () => true;
    expect(t.heart.cardHold("app", await t.card("APP-1"))).toBe(
      "a self-update is due: new cards wait for the restart",
    );
    const tool = t.heart.inspectorTools("app").find((x) => x.name === "inspect_scheduler");
    const out = (await tool?.handler({})) ?? "";
    expect(out).toContain("a self-update is due");
    expect(out).not.toContain("error budget");
  });

  it("ends the pass once the card's stop waits for a human", async () => {
    const t = await burned(["APP-1"]);
    await t.biteToBlocked("APP-1");
    await t.retryDue("APP-1");
    await t.heart.command("app", "eat");
    await until(
      () => t.heart.cachedCard("app", "APP-1")?.status === "blocked" && (t.runs.get("APP-1") ?? 0) === 2,
    );
    await t.heart.idle();
    await t.heart.command("app", "bask");
    // Its one fang_blocked retry is spent: the stop goes to the digest, for a human.
    expect(t.heart.recovery.pending("app", "APP-1")).toBe(false);
    // Retried by hand, it is a new start: the error budget holds it.
    await t.heart.setCardStatus(t.project, await t.card("APP-1"), "ready");
    await withFix(t);
    const cards = await t.heart.cards(t.project);
    expect(
      t.heart.pick(
        cards,
        () => true,
        (c) => c.id === "APP-1",
      ),
    ).toBeUndefined();
    expect(t.heart.cardHold("app", await t.card("APP-1"))).toMatch(/^error budget burned/);
  });

  it("ends the pass once the card merges", async () => {
    const t = await burned(["APP-1"]);
    await t.biteToBlocked("APP-1");
    await t.heart.setCardStatus(t.project, await t.card("APP-1"), "done");
    expect(t.heart.budgetPasses("app").size).toBe(0);
    // Reopened later, it waits on the error budget like any new start.
    t.heart.recovery.clearPending("app", "APP-1");
    await t.heart.setCardStatus(t.project, await t.card("APP-1"), "ready");
    await withFix(t);
    expect(t.heart.cardHold("app", await t.card("APP-1"))).toMatch(/^error budget burned/);
  });

  it("ends the pass of a card that merged while the budget was healthy", async () => {
    const t = await burned(["APP-1"]);
    await t.biteToBlocked("APP-1");
    // The SLOs recover: nothing reads the pass while the card merges.
    t.heart.budgetOf = () => undefined;
    t.heart.recovery.clearPending("app", "APP-1");
    await t.heart.setCardStatus(t.project, await t.card("APP-1"), "done");
    // Reopened, then a burned budget again: the pass no longer applies.
    await t.heart.setCardStatus(t.project, await t.card("APP-1"), "ready");
    t.heart.budgetOf = () => BURNED;
    await withFix(t);
    const cards = await t.heart.cards(t.project);
    expect(
      t.heart.pick(
        cards,
        () => true,
        (c) => c.id === "APP-1",
      ),
    ).toBeUndefined();
    expect(t.heart.cardHold("app", await t.card("APP-1"))).toMatch(/^error budget burned/);
  });

  it("keeps the pass through a heart restart", async () => {
    const t = await burned(["APP-1"]);
    await t.biteToBlocked("APP-1");
    // The restart comes between the bitten card's stop and its automatic retry.
    t.heart.stop();
    const h = new Heart({ ...t.heart.d });
    replaceHeart(h);
    h.budgetOf = () => BURNED;
    await h.recover();
    await t.retryDue("APP-1", h);
    const cards = await h.cards(t.project);
    expect(h.pick(cards, () => true)?.id).toBe("APP-1");
    expect(h.cardHold("app", await t.card("APP-1", h))).toBeNull();
  });

  it("forgets the pass of a card that is done when another bite stores its own", async () => {
    const t = await burned(["APP-1", "APP-2"]);
    await t.biteToBlocked("APP-1");
    await t.heart.setCardStatus(t.project, await t.card("APP-1"), "done");
    await t.biteToBlocked("APP-2");
    const stored = JSON.parse(t.heart.d.db.kvGet("budget-passes") ?? "{}") as Record<string, unknown>;
    expect(Object.keys(stored)).toEqual(["app/APP-2"]);
  });
});
