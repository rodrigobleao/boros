import { Card } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approve, newCard, report, setup, stopHeart } from "../../../test/heart-setup";
import { DecisionLedger } from "../../decisions/ledger";
import { Git } from "../../git";
import type { FakeScript } from "../../runtimes/fake";
import type { StartOptions } from "../../runtimes/types";
import { rescueRoundMetrics } from "../../usage-metrics/metrics";
import { ReviewLedger } from "../review";
import { finalRoundOf } from "./rescue-round";

afterEach(() => {
  vi.restoreAllMocks();
  stopHeart();
});

const RESCUE = /^### Review round \d+ \(rescue\)$/m;
const isRescue = (o: StartOptions) => RESCUE.test(o.instructions);

/** A reviewer's verdict asking for one change with evidence (ADR 0048). */
const changes = (summary: string) =>
  `\`\`\`boros-verdict\n${JSON.stringify({
    verdict: "changes",
    findings: [{ severity: "blocking", file: "src/a.ts", summary, evidence: `src/a.ts:1 shows ${summary}` }],
  })}\n\`\`\``;

/**
 * One ready card whose two review rounds request changes, so its rescue round runs; the review after it approves.
 * `script` adds to what the fake runtime does; `before` seeds the heart's records before the card starts.
 */
async function rescued(
  script: Pick<FakeScript, "inspect" | "fail"> & { rescue?: (text: string, turn: number) => string } = {},
  before: (env: ReturnType<typeof setup>) => void = () => {},
) {
  let reviews = 0;
  const env = setup({
    respond: (opts, text, turn) => {
      if (opts.level === "investigator") {
        // The verifier's answer cannot be read: every finding goes on (ADR 0048).
        if (text.startsWith("Verify the findings")) return "ok";
        reviews++;
        return env.fake.sessions.some(isRescue) ? approve : changes(`problem ${reviews}`);
      }
      if (isRescue(opts)) return script.rescue?.(text, turn) ?? report("done");
      return report("done");
    },
    writes: (opts) => ({ "src/a.ts": `${isRescue(opts) ? "rescued" : "a"}\n` }),
    ...(script.inspect ? { inspect: script.inspect } : {}),
    ...(script.fail ? { fail: script.fail } : {}),
  });
  env.settings.update({ roles: { rescue: [{ runtime: "fake", tier: "reasoning", model: "rescue-model" }] } });
  const project = env.heart.projects.get("app");
  for (const id of ["APP-1", "APP-2"])
    await env.backend.createCard(
      project,
      Card.parse({
        ...newCard(id),
        project: "app",
        createdAt: "2026-12-08T00:00:00Z",
        status: id === "APP-1" ? "ready" : "backlog",
      }),
    );
  before(env);
  await env.heart.command("app", "bite", "APP-1");
  await env.heart.idle();
  const index = env.fake.sessions.findIndex(isRescue);
  return {
    ...env,
    rescue: env.fake.sessions[index],
    /** What the rescue session was sent, turn by turn. */
    turns: env.fake.messages.filter((m) => m.session === index).map((m) => m.text),
    inspections: env.fake.inspections.filter((i) => i.session === index),
    status: () => env.backend.cards.get("app/APP-1")?.status,
  };
}

describe("the rescue round's clean session (#1281)", () => {
  it("briefs the rescue session with each recorded decision and its rationale", async () => {
    const t = await rescued({}, (env) => {
      new DecisionLedger(env.db).record({
        project: "app",
        card: "APP-1",
        kind: "parser",
        question: "Which parser reads the feed?",
        options: ["sax", "dom"],
        choice: "sax",
        rationale: "the feed does not fit in memory",
        sources: [],
        confidence: "high",
        reversalCost: "low",
        door: "two-way",
        status: "provisional",
        origin: "judge",
      });
    });
    const brief = t.rescue?.instructions ?? "";
    expect(brief).toContain("**Technical decisions and their rationale:**");
    expect(brief).toContain("(by judge, provisional): Which parser reads the feed? → sax");
    expect(brief).toContain("Why: the feed does not fit in memory");
    // The fang's own report, with the decision it recorded and why.
    expect(brief).toContain("reported done: did it Decisions: used X");
  });

  it("lists the review turn that failed inside the run among the attempts, with each review's outcome", async () => {
    let failed = false;
    const t = await rescued({
      fail: (opts, text) => {
        if (opts.level !== "investigator" || text.startsWith("Verify the findings") || failed)
          return undefined;
        failed = true;
        return "the model stopped answering";
      },
    });
    const brief = t.rescue?.instructions ?? "";
    expect(brief).toContain("**Earlier attempts:**");
    expect(brief).toContain("1. Card run started");
    expect(brief).toContain("a turn failed and its message was sent again");
    expect(
      brief.match(/Review session \(\w+\) \S+, started \S+ requested changes \(1 finding\)/g),
    ).toHaveLength(2);
    expect(t.status()).toBe("done");
  });

  it("keeps a finding an earlier run left open on the pull request, though no review of this run repeats it", async () => {
    const t = await rescued({}, (env) => {
      new ReviewLedger(env.db).save({ project: "app", card: "APP-1", pr: 1 }, [
        {
          id: 1,
          state: "open",
          summary: "the cache is never cleared",
          file: "src/cache.ts",
          evidence: "src/cache.ts:9 only adds entries",
          openedRound: 1,
          updatedRound: 1,
        },
      ]);
    });
    expect(t.backend.prs[0]?.number).toBe(1);
    const brief = t.rescue?.instructions ?? "";
    expect(brief).toContain("**Still unresolved from earlier reviews of this pull request:**");
    expect(brief).toContain("the cache is never cleared [F1]");
    expect(brief).toContain("Evidence: src/cache.ts:9 only adds entries");
  });

  it("gives the rescue session a history tool of its own card, and no transcript in its first turn", async () => {
    const t = await rescued({
      inspect: (opts, _text, turn) =>
        isRescue(opts) && turn === 0
          ? [
              { tool: "rescue_history", input: { section: "sessions" } },
              { tool: "rescue_history", input: { section: "attempts", card: "APP-2" } },
              { tool: "inspect_card", input: { cardId: "APP-2" } },
            ]
          : undefined,
    });
    expect(t.rescue?.inspector?.map((tool) => tool.name)).toEqual(["rescue_history"]);
    const [sessions, other, inspector] = t.inspections.map((i) => i.output);
    // Its own card's sessions, by id: the way into each one's messages.
    const reviewer = t.db.get<{ id: string }>(
      "SELECT id FROM sessions WHERE card_id = 'APP-1' AND kind = 'chew' ORDER BY started_at LIMIT 1",
    )?.id;
    expect(reviewer).toBeDefined();
    expect(sessions).toContain(`${reviewer} chew`);
    expect(other).toMatch(/^Refused: .*card APP-1 only/);
    expect(inspector).not.toContain("APP-2");
    // The first turn holds no transcript: what a reviewer wrote is read with the tool, where the brief omits it.
    const verdict = '"verdict":"changes"';
    const first = `${t.rescue?.instructions}\n${t.turns[0]}`;
    expect(first).toContain("problem 1");
    expect(first).not.toContain(verdict);
    expect(first).not.toContain("boros-verdict\n{");
    const tool = t.rescue?.inspector?.[0];
    expect(await tool?.handler({ section: "messages", session: reviewer })).toContain(verdict);
  });

  it("records the round's outcome, duration, brief size, tokens and history reads when it ends", async () => {
    const t = await rescued({
      rescue: (_text, turn) =>
        turn === 0
          ? report("needs_decision", {
              question: "The fix belongs in lib/retry.ts. May I change it?",
              scope: ["lib/retry.ts"],
            })
          : report("done"),
      inspect: (opts, _text, turn) =>
        isRescue(opts) && turn === 0
          ? [
              { tool: "rescue_history", input: { section: "sessions" } },
              { tool: "rescue_history", input: { section: "ci" } },
              { tool: "rescue_history", input: { section: "logs" } },
            ]
          : undefined,
    });
    expect(t.status()).toBe("done");
    expect(t.turns.length).toBeGreaterThanOrEqual(2);
    const session = t.db.get<{ id: string }>(
      "SELECT id FROM sessions WHERE card_id = 'APP-1' AND kind = 'fang' AND role = 'rescue'",
    )?.id;
    const measured = rescueRoundMetrics(t.db, "app", "APP-1");
    expect(measured).toMatchObject({ session, outcome: "fixed", historyRetrievals: 2 });
    // The fake runtime reports the session's total with every turn (150 a turn): the last total, never their sum.
    expect(measured?.tokens).toBe(150 * t.turns.length);
    expect(measured?.briefChars).toBeGreaterThan("### Review round 2 (rescue)".length);
    expect(measured?.briefChars).toBeLessThanOrEqual(t.rescue?.instructions.length ?? 0);
    expect(measured?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("records a round that stopped the card, and nothing for a card that had no round", async () => {
    const t = await rescued({
      rescue: () => report("blocked", { summary: "the fix needs another card" }),
    });
    expect(t.status()).toBe("blocked");
    expect(rescueRoundMetrics(t.db, "app", "APP-1")).toMatchObject({ outcome: "stopped", tokens: 150 });
    // A card whose round never ran has no record, rather than one of zeros.
    expect(rescueRoundMetrics(t.db, "app", "APP-2")).toBeNull();
  });

  it("does not start, and records no rescue level, when the branch's head commit cannot be read", async () => {
    const head = Git.prototype.head;
    let breakNext = false;
    vi.spyOn(Git.prototype, "head").mockImplementation(function (this: Git) {
      if (!breakNext) return head.call(this);
      breakNext = false;
      return Promise.reject(new Error("fatal: bad object HEAD"));
    });
    const t = await rescued({}, (env) => {
      // The second review's findings are recorded right before its fix, a rescue round: its next read is the round's.
      const attempts = env.heart.runner.attempts;
      const reviewed = attempts.reviewed.bind(attempts);
      let reviews = 0;
      attempts.reviewed = (project, card, findings) => {
        if (++reviews === 2) breakNext = true;
        reviewed(project, card, findings);
      };
    });
    expect(t.rescue).toBeUndefined();
    expect(t.heart.recovery.rescueUsed("app", "APP-1")).toBe(false);
    const reasons = t.db
      .all<{ text: string }>(
        "SELECT m.text FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.card_id = 'APP-1'",
      )
      .map((m) => m.text)
      .join("\n");
    expect(reasons).toContain("the head commit of");
    expect(reasons).toContain("fatal: bad object HEAD");
  });
});

describe("the final clean round's session (ADR 0117, boros#1723)", () => {
  const FINAL_TURN = "Take this final round now";

  /** Review n finds the earlier findings fixed (F1..F(n-1) resolved) and asks for one new change, problem n. */
  const fixedThen = (n: number) =>
    `\`\`\`boros-verdict\n${JSON.stringify({
      verdict: "changes",
      previous: Array.from({ length: n - 1 }, (_, i) => ({ finding: i + 1, state: "resolved" })),
      findings: [
        {
          severity: "blocking",
          file: "src/a.ts",
          summary: `problem ${n}`,
          evidence: `src/a.ts:1 shows problem ${n}`,
        },
      ],
    })}\n\`\`\``;

  /**
   * One ready low-risk card that writes one file, so it cannot be split: each review asks for one new change until
   * `approveAt`, then approves. The rescue role lists the strongest AI first.
   */
  async function finalRound(o: { approveAt: number; reviewRoundCap?: number }) {
    let reviews = 0;
    const env = setup({
      respond: (opts, text) => {
        if (opts.level === "investigator") {
          if (text.startsWith("Verify the findings")) return "ok";
          reviews++;
          return reviews >= o.approveAt ? approve : fixedThen(reviews);
        }
        return report("done");
      },
      writes: (opts) => ({ "src/a.ts": `${opts.model}\n` }),
    });
    env.settings.update({
      roles: {
        rescue: [
          { runtime: "fake", tier: "reasoning", model: "strongest-model" },
          { runtime: "fake", tier: "reasoning", model: "weaker-model" },
        ],
      },
      ...(o.reviewRoundCap ? { quality: { reviewRoundCap: o.reviewRoundCap } } : {}),
    });
    await env.backend.createCard(
      env.heart.projects.get("app"),
      Card.parse({
        ...newCard("APP-1", { writeScope: ["src/a.ts"] }),
        project: "app",
        createdAt: "2026-12-08T00:00:00Z",
        status: "ready",
      }),
    );
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
    const turnsOf = (i: number) => env.fake.messages.filter((m) => m.session === i).map((m) => m.text);
    const index = env.fake.sessions.findIndex((_, i) => turnsOf(i).some((t) => t.startsWith(FINAL_TURN)));
    const finals = env.db.all<{ id: string }>(
      "SELECT id FROM sessions WHERE card_id = 'APP-1' AND kind = 'fang' AND role = 'rescue' AND title = 'APP-1 final round'",
    );
    return {
      ...env,
      final: env.fake.sessions[index],
      finals,
      reviews: () => reviews,
      status: () => env.backend.cards.get("app/APP-1")?.status,
    };
  }

  it("runs the final round after two rounds without progress on the strongest AI, briefed with only the open findings", async () => {
    // Review 1: the fang fixes. Review 2 leaves as many open: a rescue round. Review 3 again: the card would split,
    // but it writes one file, so the final clean round fixes it; review 4 approves.
    const t = await finalRound({ approveAt: 4 });
    expect(t.status()).toBe("done");
    expect(t.reviews()).toBe(4);
    expect(finalRoundOf(t.db, "app", "APP-1")).toBe("spent");
    expect(t.finals).toHaveLength(1);
    expect(t.final?.model).toBe("strongest-model");
    const brief = t.final?.instructions ?? "";
    expect(brief).toContain("problem 3");
    expect(brief).not.toContain("problem 1");
    expect(brief).not.toContain("problem 2");
  });

  it("runs the final round at the review round cap on the strongest AI, briefed with only the open findings", async () => {
    // Review 1: the fang fixes. Review 2 reaches quality.reviewRoundCap: the final clean round; review 3 approves.
    const t = await finalRound({ approveAt: 3, reviewRoundCap: 2 });
    expect(t.status()).toBe("done");
    expect(t.reviews()).toBe(3);
    expect(finalRoundOf(t.db, "app", "APP-1")).toBe("spent");
    expect(t.finals).toHaveLength(1);
    expect(t.final?.model).toBe("strongest-model");
    const brief = t.final?.instructions ?? "";
    expect(brief).toContain("problem 2");
    expect(brief).not.toContain("problem 1");
  });
});
