import { join } from "node:path";
import { Card, type Risk } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, brain, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import type { StartOptions } from "../runtimes/types";
import { SettingsStore } from "../settings/store";

afterEach(stopHeart);

/** The review row of the default matrix (brain/defaults.yaml), as boros ships it. */
function defaultReviewRow() {
  const dir = tempDir("review-routing");
  const defaults = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(dir, "settings.yaml"),
    changelogFile: join(dir, "changelog.jsonl"),
  });
  return defaults.get().routing.matrix.chew;
}

/** A reviewer's verdict asking for one change with evidence: it starts the verifier (ADR 0048). */
const changes = `\`\`\`boros-verdict\n${JSON.stringify({
  verdict: "changes",
  findings: [
    { severity: "blocking", file: "src/a.ts", summary: "a bug", evidence: "src/a.ts:1 shows a bug" },
  ],
})}\n\`\`\``;

const isVerifier = (o: StartOptions) => o.instructions.includes("You are the boros review verifier");

/**
 * One card of the given risk on a heart whose review row is the default matrix's, with the Claude AIs it names
 * played by the fake runtime under their own model names. `first` answers the first review; later ones approve.
 */
async function reviewed(risk: Risk, first: string) {
  /** The model of each review turn and each verifier turn, in order. */
  const reviewers: string[] = [];
  const verifiers: string[] = [];
  const env = setup({
    respond: (opts, text) => {
      if (isVerifier(opts)) {
        verifiers.push(opts.model);
        return `\`\`\`boros-verification\n${JSON.stringify({
          findings: [{ finding: 1, confirmed: true, why: "src/a.ts:1 has it" }],
        })}\n\`\`\``;
      }
      if (opts.level === "investigator" && text.startsWith("Review the change")) {
        reviewers.push(opts.model);
        return reviewers.length === 1 ? first : approve;
      }
      return report("done");
    },
    writes: () => ({ "src/a.ts": "a\n" }),
  });
  const now = env.settings.get();
  const asFake = (id: string, model: string) => {
    const entry = now.ais.find((e) => e.id === id);
    if (!entry) throw new Error(`no ${id} in the catalogue`);
    return { ...entry, runtime: "fake" as const, model, family: "fake-claude" };
  };
  env.settings.update({
    ais: [
      ...now.ais.filter((e) => e.id !== "claude-opus" && e.id !== "claude-sonnet"),
      asFake("claude-opus", "opus"),
      asFake("claude-sonnet", "sonnet"),
    ],
    routing: { matrix: { ...now.routing.matrix, chew: defaultReviewRow() } },
    // High-risk cards merge without waiting for the user, as in the user's own settings.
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
    reviewers: () => reviewers,
    verifiers: () => verifiers,
  };
}

describe("review routing by risk (HEART-171)", () => {
  it("routes a low-risk card's review and its verifier to the cheaper AI of the default matrix", async () => {
    const t = await reviewed("low", changes);
    expect(t.status()).toBe("done");
    expect(t.reviewers().length).toBeGreaterThanOrEqual(2);
    expect(t.verifiers()).toHaveLength(1);
    expect(new Set([...t.reviewers(), ...t.verifiers()])).toEqual(new Set(["sonnet"]));
  });

  it.each(["medium", "high"] as const)("keeps a %s-risk card's review and verifier on opus", async (risk) => {
    const t = await reviewed(risk, changes);
    expect(t.status()).toBe("done");
    expect(t.verifiers()).toHaveLength(1);
    expect(new Set([...t.reviewers(), ...t.verifiers()])).toEqual(new Set(["opus"]));
  });

  it("starts no verifier session for a review without blocking findings", async () => {
    const t = await reviewed("low", approve);
    expect(t.status()).toBe("done");
    expect(t.reviewers()).toHaveLength(1);
    expect(t.verifiers()).toHaveLength(0);
  });
});

describe("the default review row (HEART-171)", () => {
  it("sends low-risk reviews to sonnet and keeps medium on opus and high on Codex, then opus", () => {
    const row = defaultReviewRow();
    expect(row.low?.[0]).toBe("claude-sonnet");
    expect(row.medium ?? row.default).toEqual(["claude-opus", "codex", "opencode"]);
    expect(row.high).toEqual(["codex", "claude-opus"]);
    expect(row.alternateFamily).toBe(true);
  });
});
