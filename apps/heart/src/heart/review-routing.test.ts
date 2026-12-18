import { join } from "node:path";
import { Card, type Risk } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, brain, newCard, replaceHeart, report, setup, stopHeart } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { Heart } from "../heart";
import { FakeAdapter } from "../runtimes/fake";
import type { StartOptions } from "../runtimes/types";
import type { StartSession } from "../sessions/manager";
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

describe("review routing rules (#1280)", () => {
  const caps = {
    toolUse: true,
    contextWindow: 200_000,
    reasoning: true,
    sandbox: true,
    web: true,
    resume: true,
  };
  const codexAi = (id: string, model: string, effort?: "high") => ({
    id,
    runtime: "codex" as const,
    model,
    ...(effort ? { effort } : {}),
    family: "openai",
    authKind: "subscription" as const,
    capabilities: caps,
  });

  /**
   * A heart with fake adapters registered under the fake and codex runtimes. Sol (on codex) implements every card; the
   * review row is the defaults' with claude-opus played by the fake runtime; the defaults' Sol rule stays on. `astra`:
   * an Astra High AI is in the catalogue.
   */
  function ruleSetup(astra: boolean) {
    const codex = new FakeAdapter({
      respond: (opts, text) =>
        opts.level === "investigator" && text.startsWith("Review the change") ? approve : report("done"),
      writes: () => ({ "src/a.ts": "a\n" }),
    });
    const t = setup({ respond: (opts) => (opts.level === "investigator" ? approve : report("done")) });
    stopHeart();
    const heart = new Heart({ ...t.heart.d, adapters: { fake: t.fake, codex }, isolated: () => true });
    replaceHeart(heart);
    const now = t.settings.get();
    const opus = now.ais.find((e) => e.id === "claude-opus");
    if (!opus) throw new Error("no claude-opus in the catalogue");
    t.settings.update({
      runtimes: { codex: { enabled: true } },
      ais: [
        ...now.ais.filter((e) => e.id !== "claude-opus"),
        { ...opus, runtime: "fake" as const, model: "opus", family: "fake-claude" },
        codexAi("codex-sol", "sol"),
        ...(astra ? [codexAi("codex-astra-high", "astra", "high")] : []),
      ],
      routing: {
        matrix: {
          ...now.routing.matrix,
          fang: { default: ["codex-sol"], low: null, medium: null, high: null, alternateFamily: false },
          chew: defaultReviewRow(),
        },
      },
      quality: { approvalRisks: [] },
    });
    /** A review session of Sol's work on a medium-risk card, as the runner starts one, with `extra` on top. */
    const review = (extra: Partial<StartSession> = {}) =>
      heart.sessions.start({
        project: "app",
        kind: "chew",
        role: "chew",
        risk: "medium",
        title: "Review APP-1",
        cardId: "APP-1",
        cwd: tempDir("review-rule"),
        level: "investigator",
        instructions: "Review.",
        readDirs: [],
        skillDirs: [],
        allowWebSearch: false,
        avoidFamily: "openai",
        author: { runtime: "codex", model: "sol", family: "openai" },
        ...extra,
      });
    const notes = (id: string) =>
      heart.sessions
        .messages(id)
        .filter((m) => m.role === "system")
        .map((m) => m.text);
    return { ...t, heart, codex, review, notes };
  }

  it("reviews Sol's medium-risk card with Astra High and the routing note names the rule", async () => {
    const t = ruleSetup(true);
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({
        ...newCard("APP-1"),
        project: "app",
        risk: "medium",
        createdAt: "2026-12-08T00:00:00Z",
        status: "ready",
      }),
    );
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.codex.sessions.map((s) => s.model)).toEqual(["sol", "astra"]);
    // Astra shares Sol's family by the rule's choice: no comment claims no reviewer of another family was available.
    expect(t.backend.comments.some((c) => c.body.includes("same-family review"))).toBe(false);
    expect(t.codex.sessions[1]?.effort).toBe("high");
    const chew = t.heart.sessions.list("app").find((s) => s.kind === "chew" && s.title === "Review APP-1");
    if (!chew) throw new Error("no review session");
    expect(t.notes(chew.id)).toContain(
      'Routing chew at medium risk (review rule "astra-high-for-sol", which prefers astra (high) on codex): `codex-astra-high` takes this.',
    );
  });

  it("lets an explicit model override for the review win over the rule, and says so", () => {
    const t = ruleSetup(true);
    const info = t.review({ modelOverride: { runtime: "fake", model: "opus" } });
    expect(info.runtime).toBe("fake");
    expect(t.codex.sessions).toHaveLength(0);
    expect(t.notes(info.id)).toContain(
      'The model override `opus` on fake wins over review rule "astra-high-for-sol".',
    );
  });

  it("falls back to the next reviewer in the chain when Astra is out of quota, and says why", () => {
    const t = ruleSetup(true);
    t.heart.sessions.cooldowns.rest("codex-astra-high", new Date(Date.now() + 3_600_000));
    const info = t.review();
    expect(info.runtime).toBe("fake");
    expect(t.codex.sessions).toHaveLength(0);
    const note = t.notes(info.id).find((n) => n.startsWith('Review rule "astra-high-for-sol"'));
    expect(note).toMatch(
      /^Review rule "astra-high-for-sol" prefers astra \(high\) on codex, but `codex-astra-high` cannot take it \(rests until .*\): the next reviewer in the chain takes it\. Routing chew at medium risk \(the row default\): `claude-opus` takes this\.$/,
    );
  });

  it("falls back to the next reviewer in the chain when Astra is not configured, and says why", () => {
    const t = ruleSetup(false);
    const info = t.review();
    expect(info.runtime).toBe("fake");
    expect(t.notes(info.id)).toContain(
      'Review rule "astra-high-for-sol" prefers astra (high) on codex, but no AI of the catalogue plays astra (high) on codex: the next reviewer in the chain takes it. Routing chew at medium risk (the row default): `claude-opus` takes this.',
    );
  });

  it("does not apply to a low- or high-risk card, or to work by another implementer", () => {
    const t = ruleSetup(true);
    const others: Array<Partial<StartSession>> = [
      { risk: "low" },
      { risk: "high" },
      { author: { runtime: "fake", model: "opus", family: "fake-claude" } },
    ];
    for (const extra of others) {
      const info = t.review(extra);
      expect(t.notes(info.id).some((n) => n.includes("review rule") || n.includes("Review rule"))).toBe(
        false,
      );
    }
    expect(t.codex.sessions.some((s) => s.model === "astra")).toBe(false);
  });
});
