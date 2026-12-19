import { join } from "node:path";
import { Card, type Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { climb, LADDER_GRACE_MS, type LadderDeps, LadderStore } from "../autopilot/ladder";
import { Db } from "../db/database";
import { type BlockCause, RecoveryStore } from "../pipeline/recovery";
import { FakeAdapter } from "../runtimes/fake";
import { BlockedRetry, type BlockedRetryDeps, INSTRUCTION_FENCE, parseInstruction } from "./blocked-retry";

const brain = join(import.meta.dirname, "..", "..", "..", "..", "brain");

const project: Project = {
  slug: "app",
  name: "App",
  repos: [{ name: "web", path: "/nowhere", github: "me/app" }],
};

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

const GOOD = [
  "The fang never answered finding F2.",
  `\`\`\`${INSTRUCTION_FENCE}`,
  JSON.stringify({
    change: "Answer F2 in src/parse.ts: reject an empty header",
    keep: "the passing tests in src/parse.test.ts",
    done: "the test 'rejects an empty header' passes",
  }),
  "```",
].join("\n");

/**
 * FIX-61's world (autopilot/ladder.test.ts) with the operator's diagnosis in front of the ladder: the recovery store,
 * an injected clock, the real ladder, and the diagnosis session played by the fake runtime.
 */
function world(opts: { reply?: string; fail?: string; hold?: () => string | null } = {}) {
  const db = new Db(":memory:");
  let now = new Date("2026-12-10T10:00:00.000Z");
  const clock = () => now;
  const recovery = new RecoveryStore(db, clock);
  const statuses = new Map<string, Card["status"]>();
  const calls: Array<{ what: string; card: string; text: string }> = [];
  const runtime = new FakeAdapter({
    respond: () => opts.reply ?? GOOD,
    fail: () => opts.fail,
  });
  const ladder: LadderDeps = {
    store: new LadderStore(db, clock),
    now: clock,
    recovery: (p, c) => recovery.get(p, c),
    rescueUsed: (p, c) => recovery.rescueUsed(p, c),
    running: () => false,
    current: async (_p, id) => card(id, statuses.get(id) ?? "blocked"),
    rewrite: async (_p, c, brief) => {
      calls.push({ what: "rewrite", card: c.id, text: brief });
      statuses.set(c.id, "ready");
    },
    split: async (_p, c, reason) => {
      calls.push({ what: "split", card: c.id, text: reason });
      statuses.set(c.id, "ready");
      return { ok: true };
    },
    cancel: async (_p, c, reason) => {
      calls.push({ what: "cancel", card: c.id, text: reason });
      statuses.set(c.id, "cancelled");
    },
    propose: async () => null,
    approve: async () => ({ verdict: "approved", why: "fine" }),
    ask: async (_p, c, question) => {
      calls.push({ what: "ask", card: c.id, text: question });
    },
    note: () => {},
    problem: (e) => {
      throw e;
    },
  };
  const charged: number[] = [];
  const deps: BlockedRetryDeps = {
    kv: { get: (k) => db.kvGet(k), set: (k, v) => db.kvSet(k, v) },
    now: clock,
    brain,
    recovery: (p, c) => recovery.get(p, c),
    rescueUsed: (p, c) => recovery.rescueUsed(p, c),
    running: () => false,
    hold: () => opts.hold?.() ?? null,
    findings: async () => "F1: the parser accepts an empty header.\nF2: no test covers an empty header.",
    ci: async () => "FAIL src/parse.test.ts > rejects an empty header",
    diff: async () => "diff --git a/src/parse.ts b/src/parse.ts\n+export function parse() {}",
    diagnose: async (spec) => {
      const session = runtime.start({
        cwd: "/nowhere",
        model: "fake",
        level: "investigator",
        instructions: spec.instructions,
        readDirs: [],
        skillDirs: [],
        sandbox: {
          writable: [],
          readable: [],
          deniedReads: [],
          allowedDomains: [],
          allowedCommands: [],
          allowCommands: false,
          env: {},
        },
        allowWebSearch: false,
      });
      session.send(spec.text);
      try {
        for await (const e of session.events)
          if (e.type === "result")
            return { text: e.text, isError: e.isError, tokens: e.usage.input + e.usage.output };
        throw new Error("the session ended without a result");
      } finally {
        session.close();
      }
    },
    charge: (tokens) => charged.push(tokens),
    retry: async (_p, c, instruction) => {
      calls.push({ what: "retry", card: c.id, text: instruction });
      statuses.set(c.id, "ready");
    },
    note: () => {},
    warn: () => {},
  };
  const diagnosis = new BlockedRetry(deps);
  /** Stop a card for `cause` with no automatic retry left, as the runner records it. */
  const block = (id: string, cause: BlockCause, reason: string) => {
    recovery.record("app", id, cause, reason, { kind: "digest", why: "its limit" });
    statuses.set(id, "blocked");
  };
  const cardsNow = (ids: string[]) => ids.map((id) => card(id, statuses.get(id) ?? "blocked"));
  /** One tick's blocked-card work: the operator's diagnosis first, then the ladder. */
  const tick = async (ids: string[]) => {
    const diagnosed = await diagnosis.pass(project, cardsNow(ids));
    const climbed = await climb(ladder, project, cardsNow(ids));
    return { diagnosed, climbed };
  };
  const advance = (ms: number) => {
    now = new Date(now.getTime() + ms);
  };
  return { db, recovery, statuses, calls, runtime, charged, diagnosis, ladder, block, tick, advance };
}

const REASON = "The review still requests changes after the rescue round: F1, F2.";

describe("the operator's blocked-card diagnosis (boros#1455)", () => {
  it("retries a review_exhausted card once with the operator's instruction before the ladder's rewrite", async () => {
    const w = world();
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);

    const first = await w.tick(["APP-1"]);
    expect(first.diagnosed.map((o) => o.outcome)).toEqual(["retried"]);
    expect(first.climbed).toEqual([]);
    const retry = w.calls.find((c) => c.what === "retry");
    expect(retry?.text).toContain("**Change:** Answer F2 in src/parse.ts: reject an empty header");
    expect(retry?.text).toContain("**Do not touch:** the passing tests in src/parse.test.ts");
    expect(retry?.text).toContain("**Done when:** the test 'rejects an empty header' passes");
    expect(w.calls.some((c) => c.what === "rewrite")).toBe(false);
    // The operator read the four things, under its runbook.
    const asked = w.runtime.messages[0]?.text ?? "";
    expect(asked).toContain(REASON);
    expect(asked).toContain("F2: no test covers an empty header.");
    expect(asked).toContain("FAIL src/parse.test.ts > rejects an empty header");
    expect(asked).toContain("diff --git a/src/parse.ts");
    expect(w.runtime.sessions[0]?.instructions).toContain("# A blocked card to diagnose");
    expect(w.charged.length).toBe(1);

    // FIX-61's case: the card blocks again for the same situation. No second diagnosis: the ladder rewrites it.
    w.block("APP-1", "review_exhausted", REASON);
    const again = await w.tick(["APP-1"]);
    expect(again.diagnosed).toEqual([]);
    expect(again.climbed.map((o) => o.outcome)).toEqual(["waiting"]);
    w.advance(LADDER_GRACE_MS);
    const later = await w.tick(["APP-1"]);
    expect(later.diagnosed).toEqual([]);
    expect(later.climbed.map((o) => o.outcome)).toEqual(["rewritten"]);
    expect(w.runtime.sessions.length).toBe(1);
    expect(w.calls.filter((c) => c.what !== "ask").map((c) => c.what)).toEqual(["retry", "rewrite"]);
  });

  it("a failed diagnosis retries nothing and falls through to the rewrite rung", async () => {
    const w = world({ reply: "I could not tell what went wrong." });
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);

    const first = await w.tick(["APP-1"]);
    expect(first.diagnosed).toEqual([
      {
        card: "APP-1",
        outcome: "failed",
        situation: "review_exhausted",
        why: `no \`${INSTRUCTION_FENCE}\` block`,
      },
    ]);
    expect(w.statuses.get("APP-1")).toBe("blocked");
    expect(first.climbed.map((o) => o.outcome)).toEqual(["waiting"]);
    w.advance(LADDER_GRACE_MS);
    const later = await w.tick(["APP-1"]);
    expect(later.diagnosed).toEqual([]);
    expect(later.climbed.map((o) => o.outcome)).toEqual(["rewritten"]);
    expect(w.calls.map((c) => c.what)).toEqual(["rewrite"]);
  });

  it("a diagnosis turn that fails falls through to the rewrite rung too", async () => {
    const w = world({ fail: "the model is overloaded" });
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);
    const first = await w.tick(["APP-1"]);
    expect(first.diagnosed.map((o) => o.outcome)).toEqual(["failed"]);
    w.advance(LADDER_GRACE_MS);
    expect((await w.tick(["APP-1"])).climbed.map((o) => o.outcome)).toEqual(["rewritten"]);
  });

  it("diagnoses a card blocked for a stop boros could not diagnose (no recorded cause)", async () => {
    const w = world();
    w.statuses.set("APP-2", "blocked");
    const first = await w.tick(["APP-2"]);
    expect(first.diagnosed).toEqual([
      expect.objectContaining({ card: "APP-2", outcome: "retried", situation: "unrecorded" }),
    ]);
    expect(w.statuses.get("APP-2")).toBe("ready");
  });

  it("leaves other causes, and a card still waiting for its rescue round, to the ladder", async () => {
    const w = world();
    w.block("APP-1", "no_changes", "No changes were produced.");
    w.block("APP-3", "review_exhausted", REASON);
    const first = await w.tick(["APP-1", "APP-3"]);
    expect(first.diagnosed).toEqual([]);
    expect(w.runtime.sessions).toEqual([]);
  });

  it("diagnoses nothing while the operator is held, and diagnoses once the hold lifts", async () => {
    let hold: string | null = "the kill switch is engaged";
    const w = world({ hold: () => hold });
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);
    expect((await w.diagnosis.pass(project, [card("APP-1")])).map((o) => o.outcome)).toEqual(["held"]);
    expect(w.runtime.sessions).toEqual([]);
    hold = null;
    expect((await w.diagnosis.pass(project, [card("APP-1")])).map((o) => o.outcome)).toEqual(["retried"]);
  });
});

describe("the operator's instruction block", () => {
  it("reads the last block and rejects an empty field", () => {
    expect(parseInstruction("no block").ok).toBe(false);
    const empty = parseInstruction(
      `\`\`\`${INSTRUCTION_FENCE}\n${JSON.stringify({ change: "x", keep: " ", done: "y" })}\n\`\`\``,
    );
    expect(empty.ok).toBe(false);
    const good = parseInstruction(GOOD);
    expect(good.ok && good.instruction.change).toBe("Answer F2 in src/parse.ts: reject an empty header");
  });
});
