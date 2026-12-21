import { join } from "node:path";
import { Card, type Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { MIGRATIONS } from "../db/migrations";
import { type BlockCause, type RecoveryRecord, RecoveryStore } from "../pipeline/recovery";
import {
  type ClimbOutcome,
  climb,
  FINAL_ROUND_STOP,
  LADDER_GRACE_MS,
  LADDER_WINDOW_MS,
  type LadderDeps,
  LadderStore,
} from "./ladder";
import type { Approval, Proposal, RemedyAsk } from "./remedy";

const project: Project = {
  slug: "app",
  name: "App",
  repos: [{ name: "web", path: "/nowhere", github: "me/app" }],
};
const DAY = LADDER_WINDOW_MS;

function card(id: string, status: Card["status"] = "blocked"): Card {
  return Card.parse({
    id,
    title: `Card ${id}`,
    project: "app",
    repo: "web",
    type: "fix",
    risk: "low",
    status,
    version: "v1",
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: ["src/**"],
    tokenBudget: 100_000,
    acceptance: ["it works", "the checks pass"],
    createdAt: "2026-12-01T00:00:00.000Z",
  });
}

/** A heart-like world: the recovery store, a clock, and remedies that record what they did. */
function world(
  opts: {
    split?: boolean;
    db?: Db;
    /** How many rewrites throw before one succeeds; none by default. */
    rewriteFails?: number;
    /** The rescue's proposal (step 1); none by default, so the ladder proposes its next rung. */
    propose?: (ask: RemedyAsk) => Proposal | null;
    /** The judge's verdict (step 2); approved by default. */
    approve?: (ask: RemedyAsk, proposal: Proposal) => Approval;
  } = {},
) {
  const db = opts.db ?? new Db(":memory:");
  let now = new Date("2026-12-10T10:00:00.000Z");
  const clock = () => now;
  const recovery = new RecoveryStore(db, clock);
  const calls: Array<{ what: string; card: string; text: string }> = [];
  const statuses = new Map<string, Card["status"]>();
  const problems: Array<{ error: string; where: string }> = [];
  let rewriteFails = opts.rewriteFails ?? 0;
  const deps: LadderDeps = {
    store: new LadderStore(db, clock),
    now: clock,
    recovery: (p, c) => recovery.get(p, c),
    rescueUsed: (p, c) => recovery.rescueUsed(p, c),
    running: () => false,
    rewrite: async (_p, c, brief) => {
      if (rewriteFails > 0) {
        rewriteFails--;
        throw new Error("the issue could not be updated");
      }
      calls.push({ what: "rewrite", card: c.id, text: brief });
      statuses.set(c.id, "ready");
    },
    split: async (_p, c, reason) => {
      calls.push({ what: "split", card: c.id, text: reason });
      if (opts.split === false) return { ok: false, reason: "no split holds" };
      statuses.set(c.id, "ready");
      return { ok: true };
    },
    cancel: async (_p, c, reason) => {
      calls.push({ what: "cancel", card: c.id, text: reason });
      statuses.set(c.id, "cancelled");
    },
    current: async (_p, id) => card(id, statuses.get(id) ?? "blocked"),
    propose: async (ask) => {
      calls.push({ what: "propose", card: ask.card.id, text: ask.allowed.join(",") });
      return opts.propose?.(ask) ?? null;
    },
    approve: async (ask, proposal) => {
      calls.push({
        what: "approve",
        card: ask.card.id,
        text: `${proposal.remedy} (default ${ask.fallback})`,
      });
      return opts.approve?.(ask, proposal) ?? { verdict: "approved", why: "fine" };
    },
    ask: async (_p, c, question) => {
      calls.push({ what: "ask", card: c.id, text: question });
    },
    note: () => {},
    problem: (e, where) => {
      problems.push({ error: e instanceof Error ? e.message : String(e), where });
    },
  };
  /** Stop a card for `cause` with no automatic retry left, as the runner records it. */
  const block = (id: string, cause: BlockCause, reason: string) => {
    recovery.record("app", id, cause, reason, { kind: "digest", why: "its limit" });
    statuses.set(id, "blocked");
  };
  const advance = (ms: number) => {
    now = new Date(now.getTime() + ms);
  };
  const pass = (ids: string[]): Promise<ClimbOutcome[]> =>
    climb(
      deps,
      project,
      ids.map((id) => card(id, statuses.get(id) ?? "blocked")),
    );
  const userCalls = () => calls.filter((c) => c.what === "ask");
  /** The remedies applied, without the rescue's proposals and the judge's approvals. */
  const remedies = () => calls.filter((c) => c.what !== "propose" && c.what !== "approve");
  return { db, deps, recovery, calls, problems, statuses, block, advance, pass, userCalls, remedies };
}

/** Block, wait out the grace, climb; `rounds` times, a day apart: the ladder for one situation. */
async function fullLadder(
  w: ReturnType<typeof world>,
  id: string,
  cause: BlockCause,
  reason: string,
  rounds = 3,
) {
  const outcomes: ClimbOutcome[] = [];
  for (let i = 0; i < rounds; i++) {
    w.block(id, cause, reason);
    w.advance(LADDER_GRACE_MS);
    outcomes.push(...(await w.pass([id])));
    w.advance(DAY);
  }
  return outcomes;
}

const SITUATIONS: Array<{ name: string; cause: BlockCause; reason: string; situation: string }> = [
  {
    name: "out_of_scope from the heart's own commit",
    cause: "out_of_scope",
    reason:
      "The branch changed .claude/rules/lessons.md outside the write scope (boros's wip commit after a restart).",
    situation: "out_of_scope",
  },
  {
    name: "push_rejected",
    cause: "crash",
    reason: "git push failed: ! [rejected] fix/APP-1 -> fix/APP-1 (non-fast-forward)",
    situation: "push_rejected",
  },
  {
    name: "review_exhausted",
    cause: "review_exhausted",
    reason: "The review still requests changes after the rescue round.",
    situation: "review_exhausted",
  },
  { name: "no_changes", cause: "no_changes", reason: "No changes were produced.", situation: "no_changes" },
];

describe("autopilot ladder: the four situations end without the user", () => {
  for (const s of SITUATIONS)
    it(`${s.name}: rewritten, then split, with a recorded reason and nothing for the user`, async () => {
      const w = world();
      if (s.cause === "review_exhausted") w.recovery.spendRescue("app", "APP-1");
      const outcomes = await fullLadder(w, "APP-1", s.cause, s.reason, 2);
      expect(outcomes.map((o) => o.outcome)).toEqual(["rewritten", "split"]);
      expect(w.statuses.get("APP-1")).toBe("ready");
      const history = w.deps.store.history("app", "APP-1");
      expect(history.map((h) => [h.situation, h.step])).toEqual([[s.situation, "split"]]);
      expect(history.every((h) => h.reason.length > 0)).toBe(true);
      expect(w.userCalls()).toEqual([]);
    });

  for (const s of SITUATIONS)
    it(`${s.name}: cancelled with a recorded reason when no split holds`, async () => {
      const w = world({ split: false });
      if (s.cause === "review_exhausted") w.recovery.spendRescue("app", "APP-1");
      const outcomes = await fullLadder(w, "APP-1", s.cause, s.reason, 2);
      expect(outcomes.map((o) => o.outcome)).toEqual(["rewritten", "cancelled"]);
      expect(w.statuses.get("APP-1")).toBe("cancelled");
      const cancel = w.calls.find((c) => c.what === "cancel");
      expect(cancel?.text).toContain("could not be split: no split holds");
      expect(w.deps.store.last("app", "APP-1", s.situation as never)?.step).toBe("cancel");
      expect(w.userCalls()).toEqual([]);
    });

  it("each of the four situations ends split or cancelled with a recorded reason and nothing for the user", async () => {
    for (const split of [true, false])
      for (const s of SITUATIONS) {
        const w = world({ split });
        if (s.cause === "review_exhausted") w.recovery.spendRescue("app", "APP-1");
        const outcomes = await fullLadder(w, "APP-1", s.cause, s.reason, 2);
        expect(outcomes.map((o) => o.outcome)).toEqual(["rewritten", split ? "split" : "cancelled"]);
        expect(w.statuses.get("APP-1")).toBe(split ? "ready" : "cancelled");
        const last = w.deps.store.last("app", "APP-1", s.situation as never);
        expect(last?.reason.length ?? 0).toBeGreaterThan(0);
        expect(w.userCalls()).toEqual([]);
      }
  });

  it("the rewritten brief holds the stop reason, the situation's remedy and the remaining criteria", async () => {
    const w = world();
    w.block("APP-1", "crash", "git push failed: ! [rejected] (non-fast-forward)");
    w.advance(LADDER_GRACE_MS);
    await w.pass(["APP-1"]);
    const brief = w.calls.find((c) => c.what === "rewrite")?.text ?? "";
    expect(brief).toContain("`push_rejected`");
    expect(brief).toContain("non-fast-forward");
    expect(brief).toContain("The remote refused the branch's push");
    expect(brief).toContain("1. it works");
    expect(brief).toContain("2. the checks pass");
  });

  it("splits a card blocked again a day after its rewrite, and cancels it after the split", async () => {
    const w = world();
    const outcomes: ClimbOutcome[] = [];
    for (let i = 0; i < 3; i++) {
      w.block("APP-1", "no_changes", "No changes were produced.");
      w.advance(DAY + LADDER_GRACE_MS);
      outcomes.push(...(await w.pass(["APP-1"])));
    }
    expect(outcomes.map((o) => o.outcome)).toEqual(["rewritten", "split", "cancelled"]);
    expect(w.calls.find((c) => c.what === "cancel")?.text).toContain("after a rewrite and a split");
  });
});

describe("autopilot ladder: a fang that reported blocked", () => {
  it("climbs once its automatic retry is used up: rewritten, split, then cancelled with a recorded reason", async () => {
    const w = world();
    const reason = "fix on the branch; the 50-run confirmation loop never finished";
    // Its one automatic retry (ADR 0040) is pending: the ladder leaves it alone.
    const retry = w.recovery.plan("app", "FIX-86", "fang_blocked");
    w.recovery.record("app", "FIX-86", "fang_blocked", reason, retry);
    w.advance(LADDER_GRACE_MS);
    expect(await w.pass(["FIX-86"])).toEqual([]);
    // The retry ran and the fang reported blocked again: no retry left.
    w.recovery.clearPending("app", "FIX-86");
    w.recovery.record(
      "app",
      "FIX-86",
      "fang_blocked",
      reason,
      w.recovery.plan("app", "FIX-86", "fang_blocked"),
    );
    expect(w.recovery.get("app", "FIX-86")?.dueAt).toBeNull();
    w.advance(LADDER_GRACE_MS);
    const first = await w.pass(["FIX-86"]);
    expect(first).toEqual([expect.objectContaining({ outcome: "rewritten", step: "rewrite" })]);
    expect(w.calls.find((c) => c.what === "rewrite")?.text).toContain("50-run confirmation loop");
    const later: ClimbOutcome[] = [];
    for (let i = 0; i < 2; i++) {
      w.block("FIX-86", "fang_blocked", reason);
      w.advance(DAY + LADDER_GRACE_MS);
      later.push(...(await w.pass(["FIX-86"])));
    }
    expect(later.map((o) => o.outcome)).toEqual(["split", "cancelled"]);
    expect(w.statuses.get("FIX-86")).toBe("cancelled");
    expect(w.userCalls()).toEqual([]);
  });
});

describe("autopilot ladder: what it leaves alone", () => {
  it("never climbs twice for the same cause within 24 hours", async () => {
    const w = world();
    w.block("APP-1", "no_changes", "No changes were produced.");
    w.advance(LADDER_GRACE_MS);
    expect((await w.pass(["APP-1"]))[0]?.outcome).toBe("rewritten");
    w.block("APP-1", "no_changes", "No changes were produced, again.");
    w.advance(DAY - LADDER_GRACE_MS - 60_000);
    const again = await w.pass(["APP-1"]);
    expect(again).toEqual([expect.objectContaining({ outcome: "waiting" })]);
    expect(w.remedies().map((c) => c.what)).toEqual(["rewrite"]);
    w.advance(LADDER_GRACE_MS + 120_000);
    expect((await w.pass(["APP-1"]))[0]?.outcome).toBe("split");
  });

  it("climbs for a new cause within the same 24 hours", async () => {
    const w = world();
    w.block("APP-1", "no_changes", "No changes were produced.");
    w.advance(LADDER_GRACE_MS);
    await w.pass(["APP-1"]);
    w.block("APP-1", "out_of_scope", "src2/x.ts is outside the write scope");
    w.advance(LADDER_GRACE_MS);
    expect((await w.pass(["APP-1"]))[0]).toEqual(expect.objectContaining({ outcome: "rewritten" }));
  });

  it("waits out the grace after a stop", async () => {
    const w = world();
    w.block("APP-1", "no_changes", "No changes were produced.");
    w.advance(LADDER_GRACE_MS - 1_000);
    expect(await w.pass(["APP-1"])).toEqual([expect.objectContaining({ outcome: "waiting" })]);
    expect(w.calls).toEqual([]);
  });

  it("leaves a card waiting for its one rescue round to the rescue pickup (ADR 0053)", async () => {
    const w = world();
    w.block("APP-1", "review_exhausted", "The review kept requesting changes.");
    w.advance(DAY);
    expect(await w.pass(["APP-1"])).toEqual([]);
  });

  it("leaves running cards and cards that are not blocked alone", async () => {
    const w = world();
    w.block("APP-1", "no_changes", "No changes were produced.");
    w.advance(DAY);
    expect(await climb({ ...w.deps, running: () => true }, project, [card("APP-1")])).toEqual([]);
    expect(await climb(w.deps, project, [card("APP-1", "ready")])).toEqual([]);
    expect(w.calls).toEqual([]);
  });

  it("asks exactly one needs_decision question for a run past its budget, and nothing else", async () => {
    const w = world();
    for (let i = 0; i < 4; i++) {
      w.block("APP-1", "budget_exhausted", "The run used its token budget and its one extension.");
      w.advance(DAY + LADDER_GRACE_MS);
      await w.pass(["APP-1"]);
    }
    expect(w.calls.map((c) => c.what)).toEqual(["ask"]);
    expect(w.userCalls()[0]?.text).toContain("Retry it, or cancel it?");
    expect(w.statuses.get("APP-1")).toBe("blocked");
  });

  it("asks nothing for the causes it can remedy itself", async () => {
    const causes: BlockCause[] = [
      "crash",
      "conflict",
      "ci_failed",
      "ci_cancelled",
      "out_of_scope",
      "no_changes",
      "fang_blocked",
      "quota_loop",
      "stalled",
    ];
    for (const cause of causes) {
      const w = world();
      await fullLadder(w, "APP-1", cause, "it stopped");
      expect(w.userCalls()).toEqual([]);
    }
  });
});

describe("autopilot ladder: the steps of a climb", () => {
  it("rescue remedy choice: the rescue is offered the rungs at or above the next one, and asking the user", async () => {
    const w = world();
    await fullLadder(w, "APP-1", "no_changes", "No changes were produced.", 2);
    const offered = w.calls.filter((c) => c.what === "propose").map((c) => c.text);
    expect(offered).toEqual(["rewrite,split,cancel,ask", "split,cancel,ask"]);
  });

  it("rescue remedy choice: an approved proposal above the next rung is applied in its place", async () => {
    const w = world({ propose: () => ({ remedy: "split", reason: "two unrelated parts" }) });
    const [outcome] = await fullLadder(w, "APP-1", "no_changes", "No changes were produced.", 1);
    expect(outcome).toMatchObject({
      outcome: "split",
      choice: { proposed: "split", by: "rescue", approval: "approved" },
    });
    expect(w.calls.some((c) => c.what === "rewrite")).toBe(false);
    expect(w.deps.store.last("app", "APP-1", "no_changes")?.reason).toContain("the rescue chose to split it");
    expect(w.userCalls()).toEqual([]);
  });

  it("applies nothing to a card the user retried while its remedy was being chosen", async () => {
    const w = world({
      approve: () => {
        w.statuses.set("APP-1", "ready");
        return { verdict: "approved", why: "fine" };
      },
    });
    const outcomes = await fullLadder(w, "APP-1", "no_changes", "No changes were produced.", 1);
    expect(outcomes).toEqual([expect.objectContaining({ outcome: "waiting" })]);
    expect(w.remedies()).toEqual([]);
  });

  it("judge approval: every remedy goes to the judge, the ladder's own rung too when the rescue proposes nothing", async () => {
    const w = world();
    const [outcome] = await fullLadder(w, "APP-1", "no_changes", "No changes were produced.", 1);
    expect(w.calls.filter((c) => c.what === "approve").map((c) => c.text)).toEqual([
      "rewrite (default rewrite)",
    ]);
    expect(outcome).toMatchObject({
      outcome: "rewritten",
      choice: { proposed: "rewrite", by: "default", approval: "approved" },
    });
  });

  it("judge approval: a denied proposal applies the ladder's default rung", async () => {
    const w = world({
      propose: () => ({ remedy: "cancel", reason: "give up" }),
      approve: () => ({ verdict: "denied", why: "a rewrite has not been tried" }),
    });
    const [outcome] = await fullLadder(w, "APP-1", "no_changes", "No changes were produced.", 1);
    expect(outcome).toMatchObject({
      outcome: "rewritten",
      choice: { proposed: "cancel", approval: "denied" },
    });
    expect(w.statuses.get("APP-1")).toBe("ready");
    expect(w.userCalls()).toEqual([]);
  });

  it("needs_decision: a remedy the judge leaves to the user asks exactly one question and climbs no further", async () => {
    const w = world({
      propose: () => ({ remedy: "cancel", reason: "the work is obsolete" }),
      approve: () => ({ verdict: "user", why: "cancelling published work is the user's call" }),
    });
    const outcomes = await fullLadder(w, "APP-1", "no_changes", "No changes were produced.", 3);
    expect(outcomes.map((o) => o.outcome)).toEqual(["asked", "waiting", "waiting"]);
    expect(w.userCalls()).toHaveLength(1);
    expect(w.userCalls()[0]?.text).toContain("the judge left it to you");
    expect(w.calls.some((c) => c.what === "cancel" || c.what === "rewrite")).toBe(false);
  });

  it("needs_decision: an approved proposal to ask the user asks exactly one question", async () => {
    const w = world({
      propose: () => ({ remedy: "ask", reason: "it needs a credential only the user has" }),
    });
    const outcomes = await fullLadder(w, "APP-1", "fang_blocked", "Needs an API key.", 2);
    expect(outcomes.map((o) => o.outcome)).toEqual(["asked", "waiting"]);
    expect(w.userCalls()).toHaveLength(1);
    expect(w.userCalls()[0]?.text).toContain("it needs a credential only the user has");
  });
});

describe("autopilot ladder: cards blocked before it existed", () => {
  it("climbs on the first pass after the update for a card blocked before FIX-61 with no recorded cause", async () => {
    const file = join(tempDir("autopilot"), "state.db");
    const before = new Db(file, { migrations: MIGRATIONS.filter((m) => m.version < 26) });
    before.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES ('app', 'OLD-1', 'blocked', 'low', '{}', '2026-11-01T00:00:00.000Z')",
    );
    before.close();
    const w = world({ db: new Db(file) });
    const outcomes = await w.pass(["OLD-1"]);
    expect(outcomes).toEqual([expect.objectContaining({ card: "OLD-1", outcome: "rewritten" })]);
    expect(w.remedies()[0]?.text).toContain("`unrecorded`");
    w.db.close();
  });

  it("climbs on the first pass for a card whose retries were used up long before the update", async () => {
    const w = world();
    w.block("FIX-86", "fang_blocked", "the 50-run confirmation loop never finished");
    w.advance(3 * DAY);
    expect(await w.pass(["FIX-86"])).toEqual([expect.objectContaining({ outcome: "rewritten" })]);
  });

  it("gives a card blocked for review_exhausted before ADR 0053 its rescue round first, then the ladder", async () => {
    const w = world();
    w.block("APP-1", "review_exhausted", "The review kept requesting changes.");
    w.advance(DAY);
    expect(w.recovery.pickUpExhaustedReviews()).toEqual(["app/APP-1"]);
    expect(await w.pass(["APP-1"])).toEqual([]);
    // Its rescue round ran and the review still requests changes.
    w.recovery.spendRescue("app", "APP-1");
    w.recovery.clearPending("app", "APP-1");
    w.recovery.record(
      "app",
      "APP-1",
      "review_exhausted",
      "Still requesting changes after the rescue round.",
      {
        kind: "digest",
        why: "no automatic retry",
      },
    );
    w.advance(LADDER_GRACE_MS);
    expect(await w.pass(["APP-1"])).toEqual([expect.objectContaining({ outcome: "rewritten" })]);
  });

  it("forgets a card that is no longer blocked, so a later block waits out its grace afresh", async () => {
    const w = world();
    w.deps.store.seen("app", "APP-1");
    await w.pass([]);
    await climb(w.deps, project, [card("APP-1", "ready")]);
    expect(w.db.get("SELECT * FROM autopilot_seen WHERE card_id = 'APP-1'")).toBeUndefined();
    const record: RecoveryRecord | null = w.recovery.get("app", "APP-1");
    expect(record).toBeNull();
    expect(await w.pass(["APP-1"])).toEqual([expect.objectContaining({ outcome: "waiting" })]);
  });

  it("reports a rewrite that throws as a problem and leaves the rung unrecorded, so the next pass climbs it again", async () => {
    const w = world({ rewriteFails: 1 });
    w.block("APP-1", "no_changes", "No changes were produced.");
    w.advance(LADDER_GRACE_MS);
    expect(await w.pass(["APP-1"])).toEqual([]);
    expect(w.problems).toEqual([
      {
        error: "the issue could not be updated",
        where: "the autopilot's rewrite rung for app/APP-1 (`no_changes`)",
      },
    ]);
    expect(w.deps.store.history("app", "APP-1")).toEqual([]);
    expect(await w.pass(["APP-1"])).toEqual([expect.objectContaining({ outcome: "rewritten" })]);
  });
});

describe("autopilot ladder: a card that cannot be split (boros#1703, ADR 0117)", () => {
  it("leaves a card that had its final clean round to the digest: no rewrite, no split, no cancel", async () => {
    const w = world();
    w.recovery.spendRescue("app", "APP-1");
    w.block(
      "APP-1",
      "review_exhausted",
      `The review still requests changes ${FINAL_ROUND_STOP} by the strongest AI (open blocking findings after each round: 2, 2), and the card cannot be split (it writes one file, src/a.ts): it goes to the digest with this reason.`,
    );
    w.advance(DAY + LADDER_GRACE_MS);
    expect(await w.pass(["APP-1"])).toEqual([]);
    expect(w.calls).toEqual([]);
    expect(w.statuses.get("APP-1")).toBe("blocked");
  });

  it("gives a card whose split answers one piece its final round instead of cancelling it", async () => {
    const w = world();
    w.deps.split = async (_p, c, reason) => {
      w.calls.push({ what: "split", card: c.id, text: reason });
      w.statuses.set(c.id, "ready");
      return { ok: false, reason: "the card is one piece", unsplittable: true };
    };
    const outcomes = await fullLadder(w, "APP-1", "no_changes", "No changes were produced.", 2);
    expect(outcomes).toEqual([
      expect.objectContaining({ step: "rewrite", outcome: "rewritten" }),
      expect.objectContaining({
        step: "split",
        outcome: "rewritten",
        reason: expect.stringContaining("It cannot be split: the card is one piece"),
      }),
    ]);
    expect(w.remedies().map((c) => c.what)).toEqual(["rewrite", "split"]);
    expect(w.statuses.get("APP-1")).toBe("ready");
  });
});
