import type { Card, Project } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approve, createCards, newCard, report, setup, stopHeart, until } from "../../../test/heart-setup";
import { RunnerCi } from "../ci-heal";
import {
  DEFAULT_LOOP_SETTINGS,
  type LoopRecord,
  type LoopState,
  type LoopStep,
  loopOf,
  MERGE_LOOP,
  nextLoopStep,
  REVIEW_LOOP,
  reviewState,
} from "./loop-guard";

afterEach(() => {
  vi.restoreAllMocks();
  return stopHeart();
});

const NOW = new Date("2026-12-18T12:00:00Z");
const state: LoopState = { commit: "a".repeat(40), ci: "1:7:failure", review: null };

/** Run `rounds` round starts of the merge loop from the same state; the steps each one took. */
function repeat(rounds: number, from: LoopRecord | null = null, s: LoopState = state): LoopStep[] {
  const steps: LoopStep[] = [];
  let record = from;
  for (let i = 0; i < rounds; i++) {
    const step = nextLoopStep(record, MERGE_LOOP, s, DEFAULT_LOOP_SETTINGS, NOW);
    steps.push(step);
    record = step.record;
  }
  return steps;
}

describe("a phase loop with no state change (boros#1425)", () => {
  it("waits 1, 2, 4 and 8 minutes before the repeated rounds, then 8 again", () => {
    const steps = repeat(6);
    expect(steps[0]?.kind).toBe("go");
    expect(steps.slice(1).map((s) => (s.kind === "wait" ? s.ms / 60_000 : s.kind))).toEqual([1, 2, 4, 8, 8]);
    expect(steps[1]?.record.nextAt).toBe("2026-12-18T12:01:00.000Z");
  });

  it("blocks the round after loopLimit rounds with no state change, naming the loop's phases", () => {
    const steps = repeat(7);
    const last = steps.at(-1);
    expect(last?.kind).toBe("block");
    expect(last?.record).toMatchObject({
      loop: "merge and CI",
      phases: ["merge", "ci"],
      rounds: 6,
      blocked: true,
    });
  });

  it("starts counting again on a new commit, a new CI run or a new review result", () => {
    const looping = repeat(4).at(-1)?.record ?? null;
    for (const changed of [
      { ...state, commit: "b".repeat(40) },
      { ...state, ci: "2:8:failure" },
      { ...state, review: reviewState(["F1 still open"]) },
    ]) {
      const step = nextLoopStep(looping, MERGE_LOOP, changed, DEFAULT_LOOP_SETTINGS, NOW);
      expect(step.kind).toBe("go");
      expect(step.record.rounds).toBe(1);
      // The next round from the new state is a first repeat again: the backoff starts over.
      const next = nextLoopStep(step.record, MERGE_LOOP, changed, DEFAULT_LOOP_SETTINGS, NOW);
      expect(next.kind === "wait" ? next.ms : null).toBe(60_000);
    }
  });

  it("starts counting again in another loop, or in the run after the loop blocked the card", () => {
    const looping = repeat(4).at(-1)?.record ?? null;
    expect(nextLoopStep(looping, REVIEW_LOOP, state, DEFAULT_LOOP_SETTINGS, NOW).kind).toBe("go");
    const blocked = repeat(7).at(-1)?.record ?? null;
    expect(nextLoopStep(blocked, MERGE_LOOP, state, DEFAULT_LOOP_SETTINGS, NOW).kind).toBe("go");
  });

  it("reads the same findings in another order as the same review result", () => {
    expect(reviewState(["a", "b"])).toBe(reviewState(["b", "a"]));
    expect(reviewState(["a"])).not.toBe(reviewState(["b"]));
  });
});

describe("a merge loop that makes no progress, through the heart (boros#1425)", () => {
  it("waits growing delays between merge rounds, opening no session meanwhile, then blocks with no_progress_loop", async () => {
    const t = setup(
      {
        respond: (opts) =>
          opts.level === "planner"
            ? `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``
            : opts.level === "investigator"
              ? approve
              : report("done"),
        writes: { "src/feature.ts": "export const feature = 1;\n" },
      },
      undefined,
      { ciProbeMs: 0 },
    );
    // The defaults scaled to milliseconds: 60, 120, 240 and 480 ms.
    t.settings.update({ pipeline: { loopBackoff: [0.001, 0.002, 0.004, 0.008], loopLimit: 6 } });
    const project = t.heart.projects.get("app") as Project;
    // The scenario of boros#1412 and boros#1417: CI stays red on the same run while main reads red, then green at
    // once, so every merge round finds the pull request exactly as the round before.
    t.backend.checkStates = Array(500).fill("failure");
    Object.assign(t.heart.runner.d, {
      mainHealth: { red: async () => true, known: () => true, green: async () => {} },
    });
    const rounds: number[] = [];
    const sessionsAt: number[] = [];
    const merge = RunnerCi.prototype.mergeHealing;
    vi.spyOn(RunnerCi.prototype, "mergeHealing").mockImplementation(function (this: never, m) {
      rounds.push(Date.now());
      sessionsAt.push(t.db.all("SELECT id FROM sessions").length);
      return merge.call(this, m);
    });
    let waiting: string | undefined;
    const card = () => t.heart.cachedCards("app").find((c: Card) => c.title === newCard("APP-1").title);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => {
      const c = card();
      const loop = c ? loopOf(t.db, "app", c.id) : null;
      if (loop?.nextAt && loop.rounds === 3 && waiting === undefined)
        void t.heart.boardView(project).then((b) => {
          waiting = b.find((x) => x.id === c?.id)?.waiting?.reason;
        });
      return c?.status === "blocked";
    });
    const id = card()?.id ?? "";

    expect(rounds).toHaveLength(6);
    const gaps = rounds.slice(1).map((at, i) => at - (rounds[i] ?? 0));
    for (const [i, least] of [60, 120, 240, 480, 480].entries())
      expect(gaps[i]).toBeGreaterThanOrEqual(least);
    // No session opened between the first merge round and the block.
    expect(new Set(sessionsAt).size).toBe(1);
    expect(t.heart.recovery.get("app", id)?.cause).toBe("no_progress_loop");
    expect(t.heart.recovery.get("app", id)?.reason).toContain(
      "The merge and CI loop (merge, ci) ran 6 rounds",
    );
    const shown = (await t.heart.boardView(project)).find((c) => c.id === id);
    expect(shown?.attemptNote).toContain("cause no_progress_loop");
    expect(loopOf(t.db, "app", id)?.blocked).toBe(true);
    expect(shown?.waiting?.reason).toContain("The merge and CI loop (merge, ci) ran 6 rounds");
    expect(waiting ?? "").toContain("The merge and CI loop (merge, ci) repeats");
  });

  it("names no loop on a card blocked for another cause after the loop blocked it", async () => {
    const t = setup({
      respond: (opts) =>
        opts.level === "planner"
          ? `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``
          : report("done"),
    });
    const project = t.heart.projects.get("app") as Project;
    await createCards(t.heart, []);
    const created = t.heart.cachedCards("app").find((c: Card) => c.title === newCard("APP-1").title) as Card;
    const id = created.id;
    await t.heart.setCardStatus(project, created, "blocked");
    const blocked = repeat(7).at(-1)?.record;
    t.db.kvSet(`phase-loop:app/${id}`, JSON.stringify(blocked));
    const shown = async () => (await t.heart.boardView(project)).find((c) => c.id === id)?.waiting?.reason;
    t.heart.recovery.record(
      "app",
      id,
      "no_progress_loop",
      "loop",
      t.heart.recovery.plan("app", id, "no_progress_loop"),
    );
    expect(await shown()).toContain("The merge and CI loop (merge, ci) ran 6 rounds");
    t.heart.recovery.record(
      "app",
      id,
      "fang_blocked",
      "the fang",
      t.heart.recovery.plan("app", id, "fang_blocked"),
    );
    expect(await shown()).toBeUndefined();
  });
});
