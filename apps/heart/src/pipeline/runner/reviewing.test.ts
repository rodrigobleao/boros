import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card, type Risk } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart, until } from "../../../test/heart-setup";
import { FINAL_ROUND_STOP } from "../../autopilot/ladder";
import { triageRows } from "../../heart/blocked-triage";
import type { FakeScript } from "../../runtimes/fake";
import type { StartOptions } from "../../runtimes/types";
import { splitKey } from "../replan";
import { ReviewLedger, type TrackedFinding } from "../review";
import { cannotSplit, finalRoundOf } from "./rescue-round";
import { mergeBlockers, nextRoundStep, openBlocking, ReviewerDropped, reviewRoundsOf } from "./reviewing";

afterEach(stopHeart);

const caps = {
  toolUse: true,
  contextWindow: 200_000,
  reasoning: true,
  sandbox: true,
  web: true,
  resume: true,
};

/** A reviewer AI on the fake runtime: `model` tells its sessions apart, `family` is what the routing compares. */
const reviewer = (id: string, model: string, family: string) => ({
  id,
  runtime: "fake" as const,
  model,
  family,
  authKind: "local" as const,
  capabilities: caps,
});

const finding = (summary: string, file: string, line: number) => ({
  severity: "blocking",
  class: "correctness",
  file,
  line,
  summary,
  evidence: `${line}: ${summary}`,
});

const verdict = (findings: unknown[]) =>
  `\`\`\`boros-verdict\n${JSON.stringify({ verdict: findings.length > 0 ? "changes" : "approve", findings })}\n\`\`\``;

const isVerifier = (o: StartOptions) => o.instructions.includes("You are the boros review verifier");
const FIX = "The review requested changes.";

/**
 * One card APP-1 of the given risk, reviewed by the AIs `chain` (in order); `first` answers each reviewer's first
 * review by model, and every later review approves. The verifier confirms every finding it is given.
 */
async function reviewed(
  risk: Risk,
  chain: Array<ReturnType<typeof reviewer>>,
  first: Record<string, string>,
  /** A runtime quota refusal for some turns, and a change to the heart before the card starts (boros#1533). */
  extra: {
    quota?: FakeScript["quota"];
    fail?: FakeScript["fail"];
    quotaWait?: FakeScript["quotaWait"];
    before?: (env: ReturnType<typeof setup>) => void;
    /** What each model answers on its later reviews, by model (default: approve). */
    later?: Record<string, string>;
  } = {},
) {
  const reviews: Array<{ model: string; instructions: string; worktreeThere: boolean }> = [];
  const verified: string[] = [];
  const fixes: string[] = [];
  const env = setup({
    respond: (opts, text) => {
      if (isVerifier(opts)) {
        verified.push(text, opts.instructions);
        const count = (opts.instructions.match(/^\d+\. /gm) ?? []).length;
        return `\`\`\`boros-verification\n${JSON.stringify({
          findings: Array.from({ length: count }, (_, i) => ({
            finding: i + 1,
            confirmed: true,
            why: "seen",
          })),
        })}\n\`\`\``;
      }
      if (opts.level === "investigator" && text.startsWith("Review the change")) {
        const seen = reviews.filter((r) => r.model === opts.model).length;
        reviews.push({
          model: opts.model,
          instructions: opts.instructions,
          worktreeThere: existsSync(opts.cwd),
        });
        return seen === 0 ? (first[opts.model] ?? approve) : (extra.later?.[opts.model] ?? approve);
      }
      if (text.startsWith(FIX)) fixes.push(text);
      return report("done");
    },
    writes: () => ({ "src/a.ts": "a\n" }),
    ...(extra.quota ? { quota: extra.quota } : {}),
    ...(extra.fail ? { fail: extra.fail } : {}),
    ...(extra.quotaWait ? { quotaWait: extra.quotaWait } : {}),
  });
  const now = env.settings.get();
  env.settings.update({
    ais: [...now.ais, ...chain],
    routing: {
      matrix: {
        ...now.routing.matrix,
        chew: {
          default: chain.map((c) => c.id),
          low: null,
          medium: null,
          high: null,
          alternateFamily: true,
        },
      },
    },
    quality: { approvalRisks: [] },
  });
  const project = env.heart.projects.get("app");
  await env.backend.createCard(
    project,
    Card.parse({
      ...newCard("APP-1"),
      project: "app",
      risk,
      createdAt: "2026-12-08T00:00:00Z",
      status: "ready",
    }),
  );
  extra.before?.(env);
  await env.heart.command("app", "bite", "APP-1");
  await env.heart.idle();
  return {
    ...env,
    status: () => env.backend.cards.get("app/APP-1")?.status,
    reviews,
    verified,
    fixes,
    reviewBodies: () => env.backend.prComments.map((c) => c.body),
  };
}

const ALPHA = reviewer("fake-alpha", "alpha-model", "alpha");
const BETA = reviewer("fake-beta", "beta-model", "beta");
const ALPHA_TWO = reviewer("fake-alpha-two", "alpha-two-model", "alpha");
/** Reviewers of the fang's own family (the setup's fang is of family "fake"). */
const FAKE_ONE = reviewer("fake-one", "one-model", "fake");
const FAKE_TWO = reviewer("fake-two", "two-model", "fake");

/** The reviewer sessions of APP-1 (verifiers left out). */
const reviewSessions = (t: {
  heart: { sessions: { list: (p: string) => Array<{ kind: string; title: string }> } };
}) =>
  t.heart.sessions
    .list("app")
    .filter((s) => s.kind === "chew" && s.title.includes("APP-1") && !s.title.startsWith("Verify"));

describe("the dual first review (boros#1522)", () => {
  it("has two reviewers of different families each review the whole diff, and sends their merged findings to the fang as one verified list", async () => {
    const shared = finding("the handle is never closed", "src/a.ts", 1);
    const t = await reviewed("medium", [ALPHA, BETA], {
      "alpha-model": verdict([shared, finding("the input is not validated", "src/a.ts", 3)]),
      "beta-model": verdict([
        { ...shared, summary: "The handle is never closed." },
        finding("y can be null", "src/b.ts", 2),
      ]),
    });
    expect(t.status()).toBe("done");
    const firstRound = t.reviews.slice(0, 2);
    expect(new Set(firstRound.map((r) => r.model))).toEqual(new Set(["alpha-model", "beta-model"]));
    // Both read the same brief and the whole diff.
    expect(firstRound[0]?.instructions).toBe(firstRound[1]?.instructions);
    expect(firstRound[0]?.instructions).toContain("src/a.ts");
    // One verifier session checks the merged, deduplicated findings.
    expect(t.verified.filter((v) => v.startsWith("Verify the findings"))).toHaveLength(1);
    expect(t.fixes).toHaveLength(1);
    const fix = t.fixes[0] ?? "";
    expect(fix.match(/the handle is never closed \[F\d+\]/gi)).toHaveLength(1);
    expect(fix).toContain("the input is not validated");
    expect(fix).toContain("y can be null");
    expect(fix).toMatch(/^3\. /m);
    expect(fix).not.toMatch(/^4\. /m);
    expect(
      t
        .reviewBodies()
        .some((b) =>
          b.includes("Two reviewers read the whole diff: `fake-alpha` (alpha) and `fake-beta` (beta)."),
        ),
    ).toBe(true);
  });

  it("runs one reviewer and starts no second session when only one family is usable", async () => {
    const t = await reviewed("high", [ALPHA, ALPHA_TWO], {
      "alpha-model": verdict([finding("the handle is never closed", "src/a.ts", 1)]),
    });
    expect(t.status()).toBe("done");
    // One reviewer per round (the finding made a second round), and never a second reviewer's session.
    expect(reviewSessions(t)).toHaveLength(2);
    expect(reviewSessions(t).filter((s) => s.title.startsWith("Second review"))).toHaveLength(0);
    expect(t.reviews.filter((r) => r.model === "alpha-two-model")).toHaveLength(0);
    expect(t.fixes[0]).toContain("the handle is never closed");
    expect(t.reviewBodies().some((b) => b.includes("Reviewers"))).toBe(false);
    // The lone reviewer is not of the author's family: no same-family note.
    expect(t.backend.comments.some((c) => c.body.includes("same-family review"))).toBe(false);
  });

  it("puts the same-family note on the pull request when the lone reviewer shares the author's family", async () => {
    const t = await reviewed("medium", [FAKE_ONE, FAKE_TWO], {});
    expect(t.status()).toBe("done");
    expect(reviewSessions(t)).toHaveLength(1);
    expect(reviewSessions(t)[0]?.title).toBe("Review APP-1");
    expect(t.reviews).toHaveLength(1);
    expect(t.backend.comments.filter((c) => c.body.includes("same-family review"))).toHaveLength(1);
  });

  it("keeps one reviewer on a low-risk card's first review", async () => {
    const t = await reviewed("low", [ALPHA, BETA], {});
    expect(t.status()).toBe("done");
    expect(t.reviews).toHaveLength(1);
    expect(t.reviewBodies().some((b) => b.includes("Reviewers"))).toBe(false);
  });

  it("completes with the first reviewer alone when the other family becomes unusable before the second starts", async () => {
    const t = await reviewed(
      "high",
      [ALPHA, BETA],
      { "alpha-model": verdict([finding("the handle is never closed", "src/a.ts", 1)]) },
      {
        before: (env) => {
          const sessions = env.heart.sessions;
          const start = sessions.start.bind(sessions);
          // Beta was chosen as the second reviewer's family, then rests before its session starts.
          Object.assign(sessions, {
            start: (spec: Parameters<typeof start>[0]) => {
              if (spec.title.startsWith("Second review"))
                sessions.cooldowns.rest("fake-beta", new Date(Date.now() + 3_600_000));
              return start(spec);
            },
          });
        },
      },
    );
    expect(t.status()).toBe("done");
    // The second session landed on alpha and left before its first turn: alpha reviewed alone, once.
    expect(t.reviews.filter((r) => r.model === "alpha-model")).toHaveLength(2);
    expect(t.reviews.filter((r) => r.model !== "alpha-model")).toHaveLength(0);
    expect(t.fixes).toHaveLength(1);
    expect(t.fixes[0]).toContain("the handle is never closed");
    expect(t.reviewBodies().some((b) => b.includes("Reviewers"))).toBe(false);
    expect(t.heart.notifier.list().some((n) => n.title.includes("second reviewer"))).toBe(false);
  });

  it("completes with the other reviewer and keeps its findings when one is refused for quota midway", async () => {
    const t = await reviewed(
      "medium",
      [ALPHA, BETA],
      {
        "alpha-model": verdict([finding("the handle is never closed", "src/a.ts", 1)]),
        "beta-model": verdict([finding("y can be null", "src/b.ts", 2)]),
      },
      {
        // Beta's first review is refused for quota; the session's later turns would be served.
        quota: (opts, text) =>
          opts.model === "beta-model" && text.startsWith("Review the change")
            ? { resetsAt: new Date(Date.now() + 3_600_000).toISOString() }
            : undefined,
      },
    );
    expect(t.status()).toBe("done");
    expect(t.fixes).toHaveLength(1);
    expect(t.fixes[0]).toContain("the handle is never closed");
    expect(t.fixes[0]).not.toContain("y can be null");
    // Neither reviewer restarted: one session each, and alpha's review ran once in the first round.
    expect(reviewSessions(t)).toHaveLength(3);
    expect(t.reviews.filter((r) => r.model === "alpha-model")).toHaveLength(2);
    expect(t.heart.notifier.list().some((n) => n.title.includes("second reviewer"))).toBe(false);
  });

  it("has one reviewer in later rounds, and a confirmed blocking finding of a later round still blocks the merge", async () => {
    const stuck = verdict([finding("the handle is never closed", "src/a.ts", 1)]);
    const t = await reviewed(
      "medium",
      [ALPHA, BETA],
      { "alpha-model": stuck },
      { later: { "alpha-model": stuck, "beta-model": stuck } },
    );
    // Beta reviewed only beside alpha in the first round: every later round has alpha alone.
    expect(t.reviews.filter((r) => r.model === "beta-model")).toHaveLength(1);
    expect(t.reviews.filter((r) => r.model === "alpha-model").length).toBeGreaterThan(1);
    expect(reviewSessions(t).filter((s) => s.title.startsWith("Second review"))).toHaveLength(1);
    expect(t.status()).not.toBe("done");
    expect(t.backend.prs.some((p) => p.card === "APP-1" && p.merged)).toBe(false);
  });

  it("fails the round for a failed first reviewer only once the second reviewer's session is over", async () => {
    const t = await reviewed(
      "medium",
      [ALPHA, BETA],
      {},
      {
        // Alpha's review fails every time; beta's takes a while, so it still works when alpha has failed.
        fail: (opts, text) =>
          opts.model === "alpha-model" && text.startsWith("Review the change")
            ? "the review broke"
            : undefined,
        quotaWait: (opts, text) =>
          opts.model === "beta-model" && text.startsWith("Review the change") ? 1_500 : undefined,
      },
    );
    expect(t.status()).not.toBe("done");
    const beta = t.reviews.filter((r) => r.model === "beta-model");
    expect(beta.length).toBeGreaterThan(0);
    // The card's worktree was still there when beta answered: the round had not failed and cleaned up under it.
    expect(beta[0]?.worktreeThere).toBe(true);
  });

  it("never tells the fang it has the first reviewer's review when that reviewer left and the second one failed", async () => {
    const told: string[] = [];
    const t = await reviewed(
      "medium",
      [ALPHA, BETA],
      { "alpha-model": verdict([finding("the handle is never closed", "src/a.ts", 1)]) },
      {
        before: (env) => {
          const runner = env.heart.runner;
          const chew = runner.chew.bind(runner);
          const tell = runner.d.tell;
          runner.d.tell = (project, session, text) => {
            told.push(text);
            tell(project, session, text);
          };
          let left: () => void = () => {};
          const firstLeft = new Promise<void>((resolve) => {
            left = resolve;
          });
          let calls = 0;
          Object.assign(runner, {
            chew: async (...args: Parameters<typeof chew>) => {
              const opts = args[7];
              calls++;
              // The first reviewer is refused for quota once the second one has started, and leaves.
              if (calls === 1) {
                opts?.started?.({
                  ai: "fake-alpha",
                  family: "alpha",
                  runtime: "fake",
                  model: "alpha-model",
                  sameFamily: false,
                });
                await new Promise((resolve) => setTimeout(resolve, 20));
                const leaves = opts?.leaveOnQuota?.() ?? false;
                left();
                if (leaves) throw new ReviewerDropped("refused for quota");
                throw new Error("the first reviewer should have left");
              }
              // The second reviewer fails after the first one left.
              if (calls === 2) {
                await firstLeft;
                throw new Error("the second review broke");
              }
              return chew(...args);
            },
          });
        },
      },
    );
    // Neither gave a review, so one reviewer reviewed as usual and its finding reached the fang.
    expect(t.fixes).toHaveLength(1);
    expect(t.fixes[0]).toContain("the handle is never closed");
    expect(told.some((text) => text.includes("has the first one's review"))).toBe(false);
  });
});

/** The rescue brief's heading (pipeline/rescue-brief.ts): what tells a rescue session apart. */
const RESCUE = /^### Review round \d+ \(rescue\)$/m;
const isRescue = (o: StartOptions) => RESCUE.test(o.instructions);
const isReplanner = (o: StartOptions) => o.instructions.includes("You are the boros replanner");
const FILES = ["src/mod/f00.ts", "src/mod/f01.ts", "src/mod/f02.ts", "src/mod/f03.ts"];

/** A verdict that raises `findings` and calls the earlier findings `resolved` (by number) fixed. */
const later = (findings: unknown[], resolved: number[] = []) =>
  `\`\`\`boros-verdict\n${JSON.stringify({
    verdict: findings.length > 0 ? "changes" : "approve",
    findings,
    previous: resolved.map((n) => ({ finding: n, state: "resolved" })),
  })}\n\`\`\``;

/** Five correctness findings, each in a file of its own, that keep their identity across rounds. */
const FIVE = FILES.concat("src/mod/f04.ts").map((file, i) => finding(`defect ${i + 1}`, file, 1));

/** Round n raises FIVE from its n-th on and resolves the earlier ones: the open findings fall by one a round. */
const falling = (n: number) =>
  later(
    FIVE.slice(n - 1),
    Array.from({ length: n - 1 }, (_, i) => i + 1),
  );

/**
 * One low-risk card APP-1 over FILES whose n-th review (n from 1, verifiers aside) `review(n, split)` answers, `split`
 * telling whether a replan ran. The verifier confirms every finding; the rescue role is a fake AI of its own model; a
 * replanner answers with two pieces unless `replan` is false.
 */
async function looping(
  review: (n: number, split: boolean) => string,
  opts: {
    tokenBudget?: number;
    /** false: the replanner gives no split; "one": it answers one piece (the card cannot be split). */
    replan?: boolean | "one";
    risk?: Card["risk"];
    /** The card's write scope (FILES by default): every write goes to its first file. */
    writeScope?: string[];
    before?: (env: ReturnType<typeof setup>) => void;
  } = {},
) {
  const own = opts.writeScope?.[0];
  let reviews = 0;
  let replans = 0;
  let fixes = 0;
  const fangFixes: string[] = [];
  const env = setup({
    respond: (o, text) => {
      if (isVerifier(o)) {
        const count = (o.instructions.match(/^\d+\. /gm) ?? []).length;
        return `\`\`\`boros-verification\n${JSON.stringify({
          findings: Array.from({ length: count }, (_, i) => ({
            finding: i + 1,
            confirmed: true,
            why: "seen",
          })),
        })}\n\`\`\``;
      }
      if (isReplanner(o)) {
        replans++;
        if (opts.replan === false) return "I cannot split this card.";
        if (opts.replan === "one")
          return `\`\`\`boros-replan\n${JSON.stringify({
            pieces: [{ title: "All of it", acceptance: ["it works"], writeScope: opts.writeScope ?? FILES }],
          })}\n\`\`\``;
        return `\`\`\`boros-replan\n${JSON.stringify({
          pieces: [
            { title: "First half", acceptance: ["the first half works"], writeScope: FILES.slice(0, 2) },
            { title: "Second half", acceptance: ["the second half works"], writeScope: FILES.slice(2) },
          ],
        })}\n\`\`\``;
      }
      if (o.level === "investigator" && text.startsWith("Review the change"))
        return review(++reviews, replans > 0);
      if (!isRescue(o) && text.startsWith(FIX)) fangFixes.push(text);
      // Every fix commits something, or the loop guard holds a round on the same commit and review (boros#1425).
      if (text.startsWith(FIX) || isRescue(o)) {
        mkdirSync(join(o.cwd, "src/mod"), { recursive: true });
        writeFileSync(
          join(o.cwd, own ?? (o.cwd.endsWith("APP-1") ? "src/mod/f01.ts" : "src/mod/f02.ts")),
          `fix ${++fixes}\n`,
        );
      }
      return report("done");
    },
    writes: (o) => ({ [own ?? (o.cwd.endsWith("APP-1") ? "src/mod/f00.ts" : "src/mod/f03.ts")]: "a\n" }),
  });
  env.settings.update({
    roles: { rescue: [{ runtime: "fake", tier: "reasoning", model: "rescue-model" }] },
    // One reviewer on every risk: these tests count reviews.
    quality: { approvalRisks: [], dualReviewRisks: [] },
  });
  const project = env.heart.projects.get("app");
  await env.backend.createCard(
    project,
    Card.parse({
      ...newCard("APP-1"),
      project: "app",
      writeScope: opts.writeScope ?? FILES,
      risk: opts.risk ?? "low",
      tokenBudget: opts.tokenBudget ?? 300_000,
      createdAt: "2026-12-08T00:00:00Z",
      status: "ready",
    }),
  );
  opts.before?.(env);
  const bite = async (id = "APP-1") => {
    await env.heart.command("app", "bite", id);
    await env.heart.idle();
  };
  await bite();
  return {
    ...env,
    project,
    bite,
    reviews: () => reviews,
    replans: () => replans,
    fangFixes,
    rescues: () => env.fake.sessions.filter(isRescue),
    status: (id = "APP-1") => env.backend.cards.get(`app/${id}`)?.status,
    stops: () =>
      env.backend.comments
        .filter((c) => c.card === "APP-1" && c.body.startsWith("### boros stopped this card"))
        .map((c) => c.body),
    /** Wait for blocked-card triage to be done with APP-1's newest stop. */
    triaged: async () => {
      const stop = env.heart.recovery.stops.list("app", "APP-1").at(-1)?.id;
      await until(() =>
        triageRows(env.heart, "app", "APP-1").some((r) => r.stopId === stop && r.step === "done"),
      );
      return triageRows(env.heart, "app", "APP-1").at(-1);
    },
  };
}

const tracked = (id: number, state: TrackedFinding["state"], extra: Partial<TrackedFinding> = {}) => ({
  id,
  state,
  summary: `finding ${id}`,
  openedRound: 1,
  updatedRound: 1,
  ...extra,
});

const step = (over: Partial<Parameters<typeof nextRoundStep>[0]>) =>
  nextRoundStep({
    // ADR 0107's rule, which medium and high risk keep; low risk has its own (ADR 0117).
    risk: "medium",
    round: 1,
    open: 3,
    previousOpen: null,
    stalled: 0,
    maxReviewRounds: 2,
    reviewRoundCap: 8,
    rescueReached: false,
    tokensUsed: 0,
    tokenBudget: 300_000,
    ...over,
  });

describe("review rounds continue while they make progress (boros#1523)", () => {
  it("continues past quality.maxReviewRounds while the open blocking findings fall, then merges", async () => {
    const t = await looping((n) => falling(n), {
      before: (env) => env.settings.update({ quality: { reviewRoundCap: 8 } }),
    });
    expect(t.status()).toBe("done");
    // Five findings, one fewer each round: the sixth review approves, past the default two rounds.
    expect(t.reviews()).toBe(6);
    expect(t.backend.prs[0]?.merged).toBe(true);
  });

  it("counts progress by identity, so replacing old findings with as many new ones is not progress", () => {
    const before = openBlocking([tracked(1, "open"), tracked(2, "open")], []);
    const after = openBlocking(
      [tracked(1, "resolved"), tracked(2, "resolved"), tracked(3, "open"), tracked(4, "open")],
      [],
    );
    expect([...after]).toEqual(["F3", "F4"]);
    expect(step({ round: 2, open: after.size, previousOpen: before.size })).toEqual({
      kind: "fix",
      by: "rescue",
      stalled: 1,
    });
    // A reworded finding keeps its number, so it is one identity; a failing check counts as itself.
    const sent = [
      "the handle leaks [F3] (correctness)",
      "The heart ran the checks again and they fail: lint",
    ];
    expect(openBlocking([tracked(3, "open"), tracked(5, "deferred")], sent).size).toBe(2);
    expect(step({ round: 2, open: 1, previousOpen: 2 })).toMatchObject({ kind: "fix", stalled: 0 });
  });

  it("runs a medium-risk card's fixes from review round 3 on the rescue role's model, one clean rescue session a round", async () => {
    const t = await looping((n) => falling(n), {
      risk: "medium",
      before: (env) => env.settings.update({ quality: { reviewRoundCap: 8 } }),
    });
    expect(t.status()).toBe("done");
    // The fang fixes the first review; the fixes for rounds 3 to 6 are rescue rounds, never limited to one.
    expect(t.fangFixes).toHaveLength(1);
    expect(t.rescues()).toHaveLength(4);
    expect(new Set(t.rescues().map((r) => r.model))).toEqual(new Set(["rescue-model"]));
    expect(step({ round: 1 })).toMatchObject({ kind: "fix", by: "fang" });
    expect(step({ round: 2, open: 2, previousOpen: 3 })).toMatchObject({ kind: "fix", by: "rescue" });
  });

  it("starts a retry at the rescue level the card already reached, never back at the fang", async () => {
    const t = await looping((n) => (n === 1 ? later([FIVE[0]]) : approve), {
      risk: "medium",
      before: (env) => env.heart.recovery.spendRescue("app", "APP-1"),
    });
    expect(t.status()).toBe("done");
    expect(t.fangFixes).toHaveLength(0);
    expect(t.rescues()).toHaveLength(1);
    expect(step({ round: 1, rescueReached: true })).toMatchObject({ kind: "fix", by: "rescue" });
  });

  it("splits a card after two rounds in a row without progress, and each piece goes through the full review", async () => {
    const same = later([FIVE[0]]);
    const t = await looping((_n, split) => (split ? approve : same));
    // One finding open after each of three reviews: the fang's fix and a rescue round made no progress.
    expect(t.reviews()).toBe(3);
    expect(t.rescues()).toHaveLength(1);
    expect(t.stops().at(-1)).toContain("no progress for 2 rounds in a row");
    expect(t.stops().at(-1)).toContain("**Cause:** `review_exhausted`");
    expect(await t.triaged()).toMatchObject({ action: "split", outcome: "split" });
    const second = [...t.backend.cards.values()].find((c) => c.title === "Second half");
    expect(second).toBeDefined();
    const reviewsBefore = t.reviews();
    await t.bite();
    expect(t.status()).toBe("done");
    await t.bite(second?.id);
    expect(t.status(second?.id)).toBe("done");
    // Both pieces were reviewed, each in its own run.
    expect(t.reviews()).toBe(reviewsBefore + 2);
    const reviewed = t.heart.sessions
      .list("app")
      .filter((s) => s.kind === "chew" && s.title.startsWith("Review "))
      .map((s) => s.title);
    expect(reviewed).toContain(`Review ${second?.id}`);
    expect(step({ round: 3, open: 1, previousOpen: 1, stalled: 1 })).toEqual({ kind: "split", stalled: 2 });
  });

  it("lists a card that cannot be split in the digest with the reason", async () => {
    const t = await looping(() => later([FIVE[0]]), { replan: false });
    expect(t.status()).toBe("blocked");
    expect(await t.triaged()).toMatchObject({ action: "split" });
    expect(t.replans()).toBeGreaterThan(0);
    const notes = t.db.all<{ title: string; detail: string }>(
      "SELECT title, detail FROM digest_items WHERE ref LIKE 'blocked-triage:%' ORDER BY rowid",
    );
    expect(notes.at(-1)?.title).toContain("APP-1: triage could not split it");
    expect(notes.at(-1)?.detail).toContain("the split could not be made");
  });

  it("splits a card at quality.reviewRoundCap (5 by default) like one whose rounds stalled, even while they make progress", async () => {
    const t = await looping((n, split) => (split ? approve : falling(n)));
    expect(t.settings.get().quality.reviewRoundCap).toBe(5);
    // Five findings, one fewer each round: the fifth review still asks for one change, and the cap ends the rounds.
    expect(t.reviews()).toBe(5);
    expect(t.stops().at(-1)).toContain("quality.reviewRoundCap (5)");
    expect(t.stops().at(-1)).toContain("boros splits the card into smaller cards");
    expect(t.stops().at(-1)).toContain("**Cause:** `review_exhausted`");
    expect(await t.triaged()).toMatchObject({ action: "split", outcome: "split" });
    expect(t.replans()).toBe(1);
    expect(step({ round: 5, open: 1, previousOpen: 2, reviewRoundCap: 5 })).toEqual({ kind: "cap" });
    // Two rounds in a row without progress still split earlier than the cap.
    expect(step({ round: 3, open: 1, previousOpen: 1, stalled: 1, reviewRoundCap: 5 })).toEqual({
      kind: "split",
      stalled: 2,
    });
  });

  it("ends the loop when the fixing sessions used the card's token budget", async () => {
    const t = await looping((n) => falling(n), { tokenBudget: 100 });
    expect(t.status()).toBe("blocked");
    // Without the budget the sixth review approves (see above): the budget ended the rounds before it.
    expect(t.reviews()).toBeLessThan(6);
    expect(t.stops().at(-1)).toContain("**Cause:** `budget_exhausted`");
    expect(t.stops().at(-1)).toContain("used the card's token budget");
    expect(step({ round: 2, open: 1, previousOpen: 2, tokensUsed: 300_000 })).toMatchObject({
      kind: "budget",
    });
  });

  it("never merges with a confirmed correctness, security, acceptance or docs finding open, and still defers tests, refactor and style", () => {
    const findings = [
      tracked(1, "open", { class: "correctness" }),
      tracked(2, "open", { class: "security" }),
      tracked(3, "open", { class: "acceptance" }),
      tracked(4, "open", { class: "docs" }),
      tracked(5, "open"),
      tracked(6, "open", { class: "tests" }),
      tracked(7, "open", { class: "refactor" }),
      tracked(8, "open", { class: "style" }),
      tracked(9, "resolved", { class: "correctness" }),
      tracked(10, "deferred", { class: "style" }),
      tracked(11, "disputed", { class: "correctness" }),
    ];
    expect(mergeBlockers(findings).map((f) => f.id)).toEqual([1, 2, 3, 4, 5]);
    expect(mergeBlockers(findings.filter((f) => f.id > 5))).toEqual([]);
  });

  it("sends a confirmed essential finding still open in the ledger back to the fixer when a review sends none, then merges", async () => {
    let injected = false;
    const t = await looping(() => approve, {
      before: (env) => {
        const runner = env.heart.runner;
        const reviewRound = runner.reviewRound.bind(runner);
        // A review that sends nothing settles its own ledger: the guard is a backstop for a finding left open there.
        runner.reviewRound = async (...args: Parameters<typeof reviewRound>) => {
          const sent = await reviewRound(...args);
          if (!injected) {
            injected = true;
            new ReviewLedger(env.db).save({ project: "app", card: "APP-1", pr: args[6] }, [
              tracked(7, "open", { class: "correctness", summary: "the token is never checked" }),
            ]);
          }
          return sent;
        };
      },
    });
    expect(t.status()).toBe("done");
    expect(t.fangFixes).toHaveLength(1);
    expect(t.fangFixes[0]).toContain("the token is never checked [F7]");
    expect(t.reviews()).toBe(2);
    expect(t.backend.prs[0]?.merged).toBe(true);
  });
});

describe("review rounds spend less on late rounds (boros#1703, ADR 0117)", () => {
  const same = later([FIVE[0]]);
  const ONE_FILE = ["src/mod/f00.ts"];

  it("lets a low-risk card's own fang fix every round while the rounds progress, with no rescue session", async () => {
    const t = await looping((n) => falling(n), {
      before: (env) => env.settings.update({ quality: { reviewRoundCap: 8 } }),
    });
    expect(t.status()).toBe("done");
    expect(t.reviews()).toBe(6);
    expect(t.fangFixes).toHaveLength(5);
    expect(t.rescues()).toHaveLength(0);
    // Every review round is counted for the digest's spend line.
    expect(reviewRoundsOf(t.db, "app", "APP-1")).toBe(6);
    expect(step({ risk: "low", round: 4, open: 2, previousOpen: 3 })).toEqual({
      kind: "fix",
      by: "fang",
      stalled: 0,
    });
    expect(step({ risk: "low", round: 2, open: 2, previousOpen: 3, rescueReached: true })).toMatchObject({
      by: "fang",
    });
  });

  it("has the rescue AI fix a low-risk round that made no progress", async () => {
    const two = later(FIVE.slice(0, 2));
    const t = await looping((n) => (n <= 2 ? two : approve));
    expect(t.status()).toBe("done");
    // The fang fixed the first review; the second left as many findings open, so the rescue AI fixed it.
    expect(t.fangFixes).toHaveLength(1);
    expect(t.rescues()).toHaveLength(1);
    expect(step({ risk: "low", round: 2, open: 2, previousOpen: 2 })).toEqual({
      kind: "fix",
      by: "rescue",
      stalled: 1,
    });
    // Before quality.maxReviewRounds, the fang fixes it still.
    expect(step({ risk: "low", round: 1, open: 2, previousOpen: 2, maxReviewRounds: 3 })).toMatchObject({
      by: "fang",
    });
  });

  it("keeps ADR 0107's rescue rule for medium and high risk", () => {
    for (const risk of ["medium", "high"] as const) {
      expect(step({ risk, round: 2, open: 2, previousOpen: 3 })).toMatchObject({ by: "rescue" });
      expect(step({ risk, round: 1, rescueReached: true })).toMatchObject({ by: "rescue" });
      expect(step({ risk, round: 1 })).toMatchObject({ by: "fang" });
    }
  });

  it("gives a one-file card one final clean round instead of a split, then sends it to the digest", async () => {
    const t = await looping(() => same, { writeScope: ONE_FILE });
    expect(t.status()).toBe("blocked");
    // Round 2 made no progress (a rescue round), round 3 would split: the final round fixes it, and review 4 is the last.
    expect(t.reviews()).toBe(4);
    expect(t.rescues()).toHaveLength(2);
    expect(t.replans()).toBe(0);
    expect(t.stops().at(-1)).toContain(FINAL_ROUND_STOP);
    expect(t.stops().at(-1)).toContain("it writes one file, src/mod/f00.ts");
    expect(await t.triaged()).toMatchObject({ action: "defer" });
    expect(finalRoundOf(t.db, "app", "APP-1")).toBe("spent");
    expect(cannotSplit(t.db, "app", { id: "APP-2", writeScope: ["src/mod/**"] })).toBeNull();
  });

  it("stops a card for its token budget, not for its final round, when the review after the final round reaches the budget", async () => {
    const t = await looping(() => same, {
      writeScope: ONE_FILE,
      before: (env) => {
        // The budget is reached by the review after the final round (the fourth review), never earlier.
        const reviewers = () =>
          env.fake.sessions.filter(
            (o) => o.level === "investigator" && !isVerifier(o) && !isReplanner(o) && !isRescue(o),
          ).length;
        const runner = env.heart.runner;
        const budgetOf = runner.budgetOf.bind(runner);
        runner.budgetOf = (...args: Parameters<typeof budgetOf>) =>
          reviewers() >= 4 ? 1 : budgetOf(...args);
      },
    });
    expect(t.status()).toBe("blocked");
    expect(t.reviews()).toBe(4);
    expect(finalRoundOf(t.db, "app", "APP-1")).toBe("spent");
    expect(t.stops().at(-1)).toContain("**Cause:** `budget_exhausted`");
    expect(t.stops().at(-1)).not.toContain(FINAL_ROUND_STOP);
  });

  it("merges a split piece whose final clean round satisfies the review, without a replan", async () => {
    const t = await looping((n) => (n <= 3 ? same : approve), {
      before: (env) =>
        env.db.kvSet(
          splitKey("app", "APP-1"),
          JSON.stringify({ from: "APP-0", siblings: [{ id: "APP-9", writeScope: ["src/other.ts"] }] }),
        ),
    });
    expect(t.status()).toBe("done");
    expect(t.reviews()).toBe(4);
    expect(t.rescues()).toHaveLength(2);
    expect(t.replans()).toBe(0);
  });

  it("treats a replan of one piece as a card that cannot be split: one final round, then the digest, never an error", async () => {
    const t = await looping(() => same, { replan: "one" });
    expect(await t.triaged()).toMatchObject({ action: "split", outcome: "final round" });
    expect(t.status()).toBe("ready");
    const rescuesBefore = t.rescues().length;
    const reviewsBefore = t.reviews();
    await t.bite();
    // The retry's first review asks for changes: the final round fixes it, and the next review is the last.
    expect(t.reviews()).toBe(reviewsBefore + 2);
    expect(t.rescues()).toHaveLength(rescuesBefore + 1);
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain(FINAL_ROUND_STOP);
    expect(t.stops().at(-1)).toContain("its replan found no smaller split");
    expect(await t.triaged()).toMatchObject({ action: "defer" });
    const escalated = t.db.all<{ title: string }>(
      "SELECT title FROM digest_items WHERE ref LIKE 'blocked-triage:%' AND title LIKE '%could not split%'",
    );
    expect(escalated).toEqual([]);
  });
});
