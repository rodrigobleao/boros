import { Card } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import type { ScopeHistory } from "../scheduler/scope-refresh";
import { fakeHistory } from "../scheduler/scope-refresh-testing";
import type { JudgeAnswer } from "../sessions/protocol";
import { useScopeHistory } from "./card-changes";
import { SCOPE_REFRESH_ONCE } from "./lifecycle";

afterEach(stopHeart);

/**
 * A default branch whose history takes as long as the test wants: every read waits until `release` is called, then
 * moves src/old.ts to src/new.ts.
 */
function hangingHistory() {
  let release = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  let opened = 0;
  const history = async (): Promise<ScopeHistory> => {
    opened++;
    await gate;
    return fakeHistory({ "src/old.ts": { kind: "moved", to: ["src/new.ts"] } });
  };
  return { history, release, opened: () => opened };
}

/** A heart whose scope refresh hangs; its project holds `cards`. */
async function hanging(cards: Array<Partial<Card> & { id: string }>) {
  const fangs: string[] = [];
  const t = setup({
    respond: (opts, input) => {
      if (opts.level === "planner" || opts.level === "investigator") return "ok";
      fangs.push(`${opts.instructions}\n${input}`);
      return report("blocked");
    },
  });
  const slow = hangingHistory();
  useScopeHistory(t.heart, slow.history);
  const project = t.heart.projects.get("app");
  if (!project) throw new Error("no project");
  for (const c of cards)
    await t.backend.createCard(
      project,
      Card.parse({
        ...newCard(c.id),
        project: "app",
        status: "ready",
        createdAt: "2026-01-01T00:00:00Z",
        ...c,
      }),
    );
  const feasts: unknown[] = [];
  t.heart.hub.subscribe("*", (m) => {
    if ((m as { type?: string }).type === "feast.updated") feasts.push(m);
  });
  return { ...t, project, slow, fangs, feasts };
}

describe("the scope refresh never holds up the tick (FIX-117)", () => {
  it("ticks every interval while a refresh takes minutes: due retries start and the board is published", async () => {
    // APP-1 waits for a card that is not done, so the tick refreshes it but never starts it.
    const t = await hanging([
      { id: "APP-1", writeScope: ["src/old.ts"], dependsOn: ["APP-9"] },
      { id: "APP-9", status: "backlog" },
      { id: "APP-2", status: "blocked" },
    ]);
    t.heart.recovery.record("app", "APP-2", "crash", "it broke", {
      kind: "retry",
      attempt: 1,
      of: 3,
      dueAt: new Date(Date.now() - 1000).toISOString(),
    });
    await t.heart.command("app", "eat");
    await until(() => t.slow.opened() > 0);
    const seen = t.feasts.length;

    t.heart.start(20);
    await until(() => t.feasts.length >= seen + 3, 5_000);

    expect(t.feasts.length).toBeGreaterThanOrEqual(seen + 3);
    expect(t.heart.lastTickAt).not.toBeNull();
    expect(t.backend.cards.get("app/APP-2")?.status).toBe("ready");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/old.ts"]);
    t.slow.release();
    await until(() => t.backend.cards.get("app/APP-1")?.writeScope.includes("src/new.ts") === true);
  });

  it("refreshes the scopes once after boot without delaying the first tick", async () => {
    // The one-off refreshes APP-1, a Ready card of an eating project the tick refreshes too, that cannot start yet.
    const t = await hanging([
      { id: "APP-1", writeScope: ["src/old.ts"], dependsOn: ["APP-9"] },
      { id: "APP-9", status: "backlog" },
    ]);
    t.heart.economy.setEat("app", "eating", null);

    t.heart.start(20);
    await until(() => t.slow.opened() > 0, 5_000);
    await until(() => t.heart.lastTickAt !== null, 5_000);

    expect(t.heart.lastTickAt).not.toBeNull();
    expect(t.db.kvGet(`${SCOPE_REFRESH_ONCE}:app`)).toBeNull();
    t.slow.release();
    await until(() => t.db.kvGet(`${SCOPE_REFRESH_ONCE}:app`) !== null);
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/new.ts"]);
  });

  it("starts a card with its refreshed scope once the refresh ends", async () => {
    const t = await hanging([{ id: "APP-1", writeScope: ["src/old.ts"] }]);

    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.slow.opened() > 0);
    expect(t.fangs).toEqual([]);
    t.slow.release();
    await until(() => t.fangs.length > 0);

    expect(t.fangs[0]).toContain("src/new.ts");
    expect(t.fangs[0]).not.toContain("src/old.ts");
    await until(() => t.db.get("SELECT 1 FROM leases WHERE card_id = 'APP-1'") === undefined);
  });
});

describe("an eat stays on while the judge decides a scope (FIX-170)", () => {
  it("keeps the project eating with no fang until the decision, then starts the card", async () => {
    const t = await hanging([{ id: "APP-1", writeScope: ["src/old.ts"] }]);
    // A merge deleted src/old.ts and its content went to two files, none clearly: the judge decides.
    useScopeHistory(t.heart, async () =>
      fakeHistory({ "src/old.ts": { kind: "ambiguous", candidates: ["src/a.ts", "src/b.ts"] } }),
    );
    let decide: (answers: JudgeAnswer[]) => void = () => {};
    const decision = new Promise<JudgeAnswer[]>((resolve) => {
      decide = resolve;
    });
    vi.spyOn(t.heart.judge, "judge").mockReturnValue(decision);

    await t.heart.command("app", "eat");
    await t.heart.tick();

    expect(t.heart.economy.eatState("app").state).toBe("eating");
    expect(t.fangs).toEqual([]);

    decide([
      {
        id: "p1",
        verdict: "decide",
        choice: "Drop it",
        rationale: "the file is gone",
        confidence: "high",
        reversalCost: "low",
        door: "two-way",
      },
    ]);
    await until(() => t.fangs.length > 0);
    await t.heart.tick();

    expect(t.fangs.length).toBeGreaterThan(0);
  });
});
