import { Card, type Risk } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart } from "../../../test/heart-setup";
import type { StartOptions } from "../../runtimes/types";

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
) {
  const reviews: Array<{ model: string; instructions: string }> = [];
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
        reviews.push({ model: opts.model, instructions: opts.instructions });
        return seen === 0 ? (first[opts.model] ?? approve) : approve;
      }
      if (text.startsWith(FIX)) fixes.push(text);
      return report("done");
    },
    writes: () => ({ "src/a.ts": "a\n" }),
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

  it("runs two independent reviewer sessions and says they share a family when only one family is usable", async () => {
    const t = await reviewed("high", [ALPHA, ALPHA_TWO], {});
    expect(t.status()).toBe("done");
    const sessions = t.heart.sessions
      .list("app")
      .filter((s) => s.kind === "chew" && s.title.includes("APP-1"));
    expect(sessions.filter((s) => !s.title.startsWith("Verify"))).toHaveLength(2);
    expect(t.reviews).toHaveLength(2);
    expect(
      t
        .reviewBodies()
        .some((b) =>
          b.includes(
            "They share the family alpha: no other family was usable, so they are two independent sessions.",
          ),
        ),
    ).toBe(true);
  });

  it("keeps one reviewer on a low-risk card's first review", async () => {
    const t = await reviewed("low", [ALPHA, BETA], {});
    expect(t.status()).toBe("done");
    expect(t.reviews).toHaveLength(1);
    expect(t.reviewBodies().some((b) => b.includes("Reviewers"))).toBe(false);
  });
});
