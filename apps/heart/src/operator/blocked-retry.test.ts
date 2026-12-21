import { join } from "node:path";
import { Card, type Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { climb, FINAL_ROUND_STOP, LADDER_GRACE_MS, type LadderDeps, LadderStore } from "../autopilot/ladder";
import { Db } from "../db/database";
import { type BlockCause, RecoveryStore } from "../pipeline/recovery";
import { FakeAdapter } from "../runtimes/fake";
import {
  BlockedRetry,
  type BlockedRetryDeps,
  capped,
  diagnosisBrief,
  INSTRUCTION_FENCE,
  INSTRUCTION_FIELD_MAX,
  instructionText,
  parseInstruction,
  READING_CAP,
  RETRY_INSTRUCTION_MAX,
} from "./blocked-retry";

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
function world(
  opts: {
    reply?: string;
    fail?: string;
    hold?: () => string | null;
    /** Runs while the diagnosis turn is being answered: what happens to the card meanwhile. */
    during?: () => void;
    findings?: () => Promise<string | null>;
    /** Runs while the retry is prepared (a fetch, a comment), before the card moves. */
    preparing?: () => void;
    /** Runs while the card is read again. */
    reading?: () => void;
    /** Whether triage still owes the card its decision. */
    triaging?: () => boolean;
    /** The diagnosis session's failure, thrown instead of answering. */
    throws?: () => Error;
  } = {},
) {
  const db = new Db(":memory:");
  let now = new Date("2026-12-10T10:00:00.000Z");
  const clock = () => now;
  const recovery = new RecoveryStore(db, clock);
  const statuses = new Map<string, Card["status"]>();
  const calls: Array<{ what: string; card: string; text: string }> = [];
  const runtime = new FakeAdapter({
    respond: () => {
      opts.during?.();
      return opts.reply ?? GOOD;
    },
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
  const irreversibleReads: Array<{ reason: string; cause: string }> = [];
  const charged: Array<{ tokens: number; turns: number }> = [];
  const warnings: string[] = [];
  const notes: string[] = [];
  const deps: BlockedRetryDeps = {
    kv: { get: (k) => db.kvGet(k), set: (k, v) => db.kvSet(k, v) },
    now: clock,
    brain,
    recovery: (p, c) => recovery.get(p, c),
    rescueUsed: (p, c) => recovery.rescueUsed(p, c),
    running: () => false,
    heartCard: (c) => /^(RESCUE|ADOPT|LESSONS)-\d+$/.test(c.id),
    triaging: () => opts.triaging?.() ?? false,
    hold: () => opts.hold?.() ?? null,
    // The triage's own reading of a stop reason (heart/blocked-triage.ts irreversibleStep), in short.
    irreversible: (reason, cause) => {
      irreversibleReads.push({ reason, cause });
      return /credentials?|api key/i.test(reason) ? "credentials" : null;
    },
    current: async (_p, id) => {
      opts.reading?.();
      return card(id, statuses.get(id) ?? "blocked");
    },
    findings:
      opts.findings ??
      (async () => "F1: the parser accepts an empty header.\nF2: no test covers an empty header."),
    ci: async () => "FAIL src/parse.test.ts > rejects an empty header",
    diff: async () => "diff --git a/src/parse.ts b/src/parse.ts\n+export function parse() {}",
    diagnose: async (spec) => {
      const thrown = opts.throws?.();
      if (thrown) throw thrown;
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
    charge: (tokens, turns) => charged.push({ tokens, turns }),
    // As the heart's retry: prepared first, then the card and the holds read again before the card moves.
    retry: async (_p, c, instruction, _record, recheck) => {
      opts.preparing?.();
      const refused = await recheck();
      if (refused) return refused;
      calls.push({ what: "retry", card: c.id, text: instruction });
      statuses.set(c.id, "ready");
      return null;
    },
    note: (_p, text) => notes.push(text),
    warn: (line) => warnings.push(line),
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
  return {
    db,
    recovery,
    statuses,
    calls,
    runtime,
    charged,
    irreversibleReads,
    warnings,
    notes,
    diagnosis,
    ladder,
    block,
    tick,
    advance,
  };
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
    expect(w.charged.reduce((n, c) => n + c.turns, 0)).toBe(1);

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

  it("never diagnoses a card that had its final clean round: it waits in the digest (boros#1703, ADR 0117)", async () => {
    const w = world();
    w.recovery.spendRescue("app", "APP-1");
    w.block(
      "APP-1",
      "review_exhausted",
      `The review still requests changes ${FINAL_ROUND_STOP} by the strongest AI (open blocking findings after each round: 2, 2), and the card cannot be split (it writes one file, src/a.ts): it goes to the digest with this reason.`,
    );
    const first = await w.tick(["APP-1"]);
    expect(first.diagnosed).toEqual([]);
    expect(w.runtime.sessions).toEqual([]);
    w.advance(LADDER_GRACE_MS);
    const later = await w.tick(["APP-1"]);
    expect(later.diagnosed).toEqual([]);
    expect(later.climbed).toEqual([]);
    expect(w.calls.filter((c) => c.what !== "ask")).toEqual([]);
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

describe("what the diagnosis never acts on (boros#1455)", () => {
  it("never diagnoses a stop that needs an irreversible step: it stays the user's and the ladder's", async () => {
    const w = world();
    w.recovery.spendRescue("app", "APP-1");
    // The triage held this stop (ADR 0095): its retry was dropped, so no retry is pending.
    w.block("APP-1", "review_exhausted", "The review asks for production credentials to finish the check.");
    const first = await w.tick(["APP-1"]);
    expect(first.diagnosed).toEqual([]);
    expect(w.runtime.sessions).toEqual([]);
    expect(w.calls).toEqual([]);
    expect(w.diagnosis.tried("app", "APP-1", "review_exhausted")).toBe(false);
    // The ladder is still its fallback.
    expect(first.climbed.map((o) => o.outcome)).toEqual(["waiting"]);
  });

  it("reads a stop for irreversible steps with the stop's cause, as triage does", async () => {
    const w = world();
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);
    await w.diagnosis.pass(project, [card("APP-1")]);
    expect(w.irreversibleReads.length).toBeGreaterThan(0);
    expect(w.irreversibleReads.every((r) => r.cause === "review_exhausted" && r.reason === REASON)).toBe(
      true,
    );
  });

  it("drops the instruction when the card stopped again while it was diagnosed", async () => {
    const w = world({
      during: () => {
        w.advance(60_000);
        w.block("APP-1", "review_exhausted", "A newer review found other problems: F7.");
      },
    });
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);
    const [outcome] = await w.diagnosis.pass(project, [card("APP-1")]);
    expect(outcome).toMatchObject({ outcome: "failed", why: "the card changed while it was diagnosed" });
    expect(w.calls).toEqual([]);
  });

  it("drops the instruction when the user retried the card while it was diagnosed", async () => {
    const w = world({ during: () => w.statuses.set("APP-1", "in_progress") });
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);
    const [outcome] = await w.diagnosis.pass(project, [card("APP-1")]);
    expect(outcome).toMatchObject({ outcome: "failed", why: "the card changed while it was diagnosed" });
    expect(w.calls).toEqual([]);
  });

  it("applies no retry when the operator is stopped while it diagnoses", async () => {
    let hold: string | null = null;
    const w = world({
      hold: () => hold,
      during: () => {
        hold = "the kill switch is engaged";
      },
    });
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);
    const [outcome] = await w.diagnosis.pass(project, [card("APP-1")]);
    expect(outcome).toMatchObject({
      outcome: "failed",
      why: "the operator was stopped meanwhile",
    });
    expect(w.calls).toEqual([]);
    expect(w.statuses.get("APP-1")).toBe("blocked");
  });

  it("starts no session when the operator is stopped while the readings are fetched, and diagnoses later", async () => {
    let hold: string | null = null;
    const w = world({
      hold: () => hold,
      findings: async () => {
        hold = "the circuit breaker of app is open";
        return "F1";
      },
    });
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);
    expect((await w.diagnosis.pass(project, [card("APP-1")])).map((o) => o.outcome)).toEqual(["waiting"]);
    expect(w.runtime.sessions).toEqual([]);
    expect(w.diagnosis.tried("app", "APP-1", "review_exhausted")).toBe(false);
  });

  it("applies no retry when the card is cancelled while its retry is prepared", async () => {
    const w = world({ preparing: () => w.statuses.set("APP-1", "cancelled") });
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);
    const [outcome] = await w.diagnosis.pass(project, [card("APP-1")]);
    expect(outcome).toMatchObject({ outcome: "failed", why: "the card changed while it was diagnosed" });
    expect(w.calls).toEqual([]);
    expect(w.statuses.get("APP-1")).toBe("cancelled");
  });

  it("applies no retry when the operator is stopped while its retry is prepared", async () => {
    let hold: string | null = null;
    const w = world({
      hold: () => hold,
      preparing: () => {
        hold = "the kill switch is engaged";
      },
    });
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);
    const [outcome] = await w.diagnosis.pass(project, [card("APP-1")]);
    expect(outcome).toMatchObject({
      outcome: "failed",
      why: "the operator was stopped meanwhile",
    });
    expect(w.calls).toEqual([]);
    expect(w.statuses.get("APP-1")).toBe("blocked");
  });

  it("reads the operator's holds after the card is read again, so a stop during that read counts", async () => {
    let hold: string | null = null;
    let reads = 0;
    const w = world({
      hold: () => hold,
      // The last read, right before the card moves: the operator is stopped while it is on its way.
      reading: () => {
        reads++;
        if (reads === 3) hold = "the circuit breaker of app is open";
      },
    });
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);
    const [outcome] = await w.diagnosis.pass(project, [card("APP-1")]);
    expect(outcome).toMatchObject({
      outcome: "failed",
      why: "the operator was stopped meanwhile",
    });
    expect(w.calls).toEqual([]);
  });

  it("waits for blocked-card triage to act on the stop before it diagnoses", async () => {
    let triaging = true;
    const w = world({ triaging: () => triaging });
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);
    expect((await w.diagnosis.pass(project, [card("APP-1")])).map((o) => o.outcome)).toEqual(["waiting"]);
    expect(w.runtime.sessions).toEqual([]);
    expect(w.diagnosis.tried("app", "APP-1", "review_exhausted")).toBe(false);
    triaging = false;
    expect((await w.diagnosis.pass(project, [card("APP-1")])).map((o) => o.outcome)).toEqual(["retried"]);
  });

  it("never diagnoses a card the heart runs itself, as a blocked adoption with no recovery record", async () => {
    const w = world();
    w.statuses.set("ADOPT-1", "blocked");
    const first = await w.tick(["ADOPT-1"]);
    expect(first.diagnosed).toEqual([]);
    expect(w.runtime.sessions).toEqual([]);
    expect(w.statuses.get("ADOPT-1")).toBe("blocked");
  });

  it("charges the diagnosis turn as it is sent, before its reply", async () => {
    let chargedBeforeReply: number | null = null;
    const w = world({
      during: () => {
        chargedBeforeReply = w.charged.reduce((n, c) => n + c.turns, 0);
      },
    });
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);
    await w.diagnosis.pass(project, [card("APP-1")]);
    expect(chargedBeforeReply).toBe(1);
    expect(w.charged.reduce((n, c) => n + c.turns, 0)).toBe(1);
  });

  it("keeps the turn charged when the diagnosis session cannot be sent", async () => {
    const w = world({ throws: () => new Error("the runtime refused the session") });
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);
    const [outcome] = await w.diagnosis.pass(project, [card("APP-1")]);
    expect(outcome?.outcome).toBe("failed");
    expect(w.charged).toEqual([{ tokens: 0, turns: 1 }]);
  });
});

describe("what the diagnosis writes (boros#1455)", () => {
  it("keeps the retry instruction within retry_card's limit for a long stop reason", async () => {
    const w = world();
    const long = `The review still requests changes: ${"evidence ".repeat(1_000)}`;
    expect(long.length).toBeGreaterThan(RETRY_INSTRUCTION_MAX);
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", long);
    const [outcome] = await w.diagnosis.pass(project, [card("APP-1")]);
    expect(outcome?.outcome).toBe("retried");
    const text = w.calls.find((c) => c.what === "retry")?.text ?? "";
    expect(text.length).toBeLessThanOrEqual(RETRY_INSTRUCTION_MAX);
    expect(text).toContain("[…cut: the whole reason is in the card's last stop comment]");
    // The operator's own instruction is never what is cut.
    expect(text).toContain("**Change:** Answer F2 in src/parse.ts: reject an empty header");
    expect(text).toContain("**Done when:** the test 'rejects an empty header' passes");
  });

  it("holds the limit with the longest instruction the operator may write", () => {
    const field = "x".repeat(INSTRUCTION_FIELD_MAX);
    const text = instructionText("review_exhausted", "r".repeat(9_000), {
      change: field,
      keep: field,
      done: field,
    });
    expect(text.length).toBeLessThanOrEqual(RETRY_INSTRUCTION_MAX);
    const tooLong = parseInstruction(
      `\`\`\`${INSTRUCTION_FENCE}\n${JSON.stringify({ change: `${field}x`, keep: "k", done: "d" })}\n\`\`\``,
    );
    expect(tooLong.ok).toBe(false);
  });

  const SENSITIVE =
    "401 for jane.doe@example.com with api_key=sk-live-0123456789abcdef and Bearer abcdefghijklmnopqrstuvwxyz012345";
  const leaked = (text: string) =>
    ["jane.doe@example.com", "sk-live-0123456789abcdef", "abcdefghijklmnopqrstuvwxyz012345"].filter((s) =>
      text.includes(s),
    );

  it("logs and notes no runtime error text: personal data and secrets stay out", async () => {
    const w = world({ fail: SENSITIVE });
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);
    const [outcome] = await w.diagnosis.pass(project, [card("APP-1")]);
    expect(outcome?.outcome).toBe("failed");
    const written = [
      ...w.warnings,
      ...w.notes,
      w.db.kvGet("operator.blocked-retry.app/APP-1/review_exhausted") ?? "",
      JSON.stringify(outcome),
    ].join("\n");
    expect(w.warnings.length).toBe(1);
    expect(written).toContain("its turn ended with a runtime error");
    expect(leaked(written)).toEqual([]);
  });

  it("logs a fixed description of a kill switch engaged during the diagnosis, never its free-text reason", async () => {
    let hold: string | null = null;
    const w = world({
      hold: () => hold,
      during: () => {
        hold = `kill switch engaged by jane.doe@example.com: ${SENSITIVE}`;
      },
    });
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);
    const [outcome] = await w.diagnosis.pass(project, [card("APP-1")]);
    expect(outcome).toMatchObject({ outcome: "failed", why: "the operator was stopped meanwhile" });
    const written = [
      ...w.warnings,
      ...w.notes,
      w.db.kvGet("operator.blocked-retry.app/APP-1/review_exhausted") ?? "",
      JSON.stringify(outcome),
    ].join("\n");
    expect(w.warnings.length).toBe(1);
    expect(leaked(written)).toEqual([]);
  });

  it("logs only the kind of an exception from the session or a reading, never its message", async () => {
    const thrown = Object.assign(new Error(SENSITIVE), { code: "ECONNRESET" });
    const w = world({ throws: () => thrown });
    w.recovery.spendRescue("app", "APP-1");
    w.block("APP-1", "review_exhausted", REASON);
    const [outcome] = await w.diagnosis.pass(project, [card("APP-1")]);
    expect(outcome).toMatchObject({ outcome: "failed", why: "it failed: Error (ECONNRESET)" });

    const r = world({ findings: async () => Promise.reject(new TypeError(SENSITIVE)) });
    r.recovery.spendRescue("app", "APP-2");
    r.block("APP-2", "review_exhausted", REASON);
    const [reading] = await r.diagnosis.pass(project, [card("APP-2")]);
    expect(reading).toMatchObject({ outcome: "waiting", why: "its readings failed: TypeError" });
    const written = [...w.warnings, ...w.notes, ...r.warnings, JSON.stringify([outcome, reading])].join("\n");
    expect(leaked(written)).toEqual([]);
  });

  it("never quotes the reply in why its block is not JSON", () => {
    const parsed = parseInstruction(`\`\`\`${INSTRUCTION_FENCE}\n{"change": jane.doe@example.com}\n\`\`\``);
    expect(parsed).toEqual({ ok: false, why: "its block is not JSON" });
  });

  it("says where a reading too long for the brief was cut", () => {
    const findings = `${"f".repeat(READING_CAP)}TAIL`;
    const ci = `HEAD${"c".repeat(READING_CAP)}`;
    const brief = diagnosisBrief(card("APP-1"), "review_exhausted", {
      reason: REASON,
      findings,
      ci,
      diff: "short diff",
    });
    expect(brief).toContain("[cut here: 4 more characters were left out of this brief]");
    expect(brief).not.toContain("TAIL");
    // A log's failure is at its end: the start is what is left out.
    expect(brief).toContain("[cut here: the first 4 characters were left out of this brief]");
    expect(brief).not.toContain("HEAD");
    expect(capped("short diff", "start")).toBe("short diff");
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
