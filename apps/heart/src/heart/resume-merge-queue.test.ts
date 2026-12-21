import { basename } from "node:path";
import { Card, type CardStatus } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, replaceHeart, report, setup, stopHeart } from "../../test/heart-setup";
import { Heart } from "../heart";

afterEach(stopHeart);

/**
 * A heart whose merge queue reads as full (scheduler.maxMergeQueue is 3 by default) and stays so, the state a restart
 * leaves when cards in the queue were interrupted (FIX-247). Each card writes its own file; APP-1's fang hangs, so it
 * keeps running.
 */
function fullQueue() {
  const t = setup({
    respond: (opts) => (opts.level === "investigator" ? approve : report("done", { lessons: [] })),
    writes: (opts) => ({ [`src/${basename(opts.cwd)}.ts`]: "x\n" }),
    hang: (opts) => opts.level === "executor" && basename(opts.cwd) === "APP-1",
  });
  stopHeart();
  const heart = new Heart({
    ...t.heart.d,
    signals: () => ({ cpu: 0.1, memory: 0.1, rateLimitedRecently: false, mergeQueue: 3, freeDiskGb: 100 }),
  });
  replaceHeart(heart);
  const add = (id: string, status: CardStatus) =>
    t.backend.cards.set(
      `app/${id}`,
      Card.parse({
        ...newCard(id, { title: `Card ${id} of FIX-247`, writeScope: [`src/${id}.ts`] }),
        project: "app",
        status,
        createdAt: "2026-12-01T00:00:00Z",
      }),
    );
  const status = (id: string) => t.backend.cards.get(`app/${id}`)?.status;
  /** Tick until `done` holds, as the loop would; false if it never does. */
  const tickUntil = async (done: () => boolean): Promise<boolean> => {
    const deadline = Date.now() + 40_000;
    while (Date.now() < deadline) {
      await heart.tick();
      if (done()) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return done();
  };
  return { ...t, heart, add, status, tickUntil };
}

describe("cards a restart interrupted resume through a full merge queue (FIX-247)", () => {
  it("resumes the 7 interrupted cards, 3 of them in the merge queue, beside the running one, and they merge", async () => {
    const t = fullQueue();
    t.add("APP-1", "ready");
    expect(await t.heart.command("app", "bite", "APP-1")).toMatch(/^Next:/);
    expect(await t.tickUntil(() => t.heart.runner.turnsRunning().includes("app/APP-1"))).toBe(true);
    // 2026-12-12 05:31: 3 cards in the merge queue (review) and 4 in progress were interrupted by the restart.
    const interrupted = ["APP-2", "APP-3", "APP-4", "APP-5", "APP-6", "APP-7", "APP-8"];
    interrupted.forEach((id, i) => {
      t.add(id, i < 3 ? "review" : "in_progress");
      t.heart.rememberResume(`app/${id}`);
    });
    await t.heart.tick();
    // scheduler.maxAgents is 6: APP-1 and five resumed cards. A resumed card may already have merged by now (its fake
    // fang answers at once), so count the ones that started, running or done, not only those still running.
    const started = (id: string) => t.heart.running.has(`app/${id}`) || t.status(id) === "done";
    expect(interrupted.filter(started)).toHaveLength(5);
    expect(await t.tickUntil(() => interrupted.every((id) => t.status(id) === "done"))).toBe(true);
    expect(t.heart.resumeList()).toEqual([]);
  });

  it("starts no new Ready card while the merge queue is full of cards with live runs", async () => {
    const t = fullQueue();
    t.add("APP-1", "ready");
    expect(await t.heart.command("app", "bite", "APP-1")).toMatch(/^Next:/);
    expect(await t.tickUntil(() => t.heart.runner.turnsRunning().includes("app/APP-1"))).toBe(true);
    t.add("APP-2", "ready");
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    await t.heart.tick();
    expect(t.heart.running.has("app/APP-2")).toBe(false);
    expect(t.status("APP-2")).toBe("ready");
  });

  it("resumes interrupted queue cards once the last running card has ended", async () => {
    const t = fullQueue();
    // Nothing runs: the last running card ended while these two waited.
    t.add("APP-2", "review");
    t.add("APP-3", "in_progress");
    t.heart.rememberResume("app/APP-2");
    t.heart.rememberResume("app/APP-3");
    await t.heart.tick();
    expect(t.heart.running.has("app/APP-2")).toBe(true);
    expect(t.heart.running.has("app/APP-3")).toBe(true);
    expect(await t.tickUntil(() => t.status("APP-2") === "done" && t.status("APP-3") === "done")).toBe(true);
  });
});
