import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, git, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import type { FakeScript } from "../runtimes/fake";

afterEach(stopHeart);

/**
 * A card stopped out_of_scope for a protected path (FIX-208): the heart widens it by itself when high risk needs no
 * approval under `quality.approvalRisks`, and leaves it to the digest otherwise.
 */
describe("a card stopped for a protected path outside its scope", () => {
  async function recovering(approvalRisks: Array<"low" | "medium" | "high">) {
    let clock = new Date("2026-12-08T10:00:00.000Z");
    const script: FakeScript = {
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { ".github/workflows/ci.yml": "on: push\n" },
    };
    const env = setup(script, undefined, { now: () => clock });
    env.settings.update({ quality: { approvalRisks } });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1"),
        project: "app",
        createdAt: "2026-12-08T00:00:00Z",
        status: "ready",
      }),
    );
    const bite = async () => {
      await env.heart.command("app", "bite", "APP-1");
      await env.heart.idle();
    };
    const later = async (ms: number) => {
      clock = new Date(clock.getTime() + ms);
      await env.heart.tick();
    };
    const card = () => env.backend.cards.get("app/APP-1");
    const comments = () => env.backend.comments.filter((c) => c.card === "APP-1").map((c) => c.body);
    const failure = async () =>
      (await env.heart.digestOf("app")).items.find((i) => i.kind === "failure" && i.ref === "APP-1");
    return { ...env, bite, later, card, comments, failure };
  }

  it("widens the scope with the protected path, raises the card to high risk and retries it when approval is not required", async () => {
    const t = await recovering([]);
    await t.bite();
    expect(t.card()?.status).toBe("blocked");
    expect(t.card()?.writeScope).toEqual(["src/**", ".github/workflows/ci.yml"]);
    expect(t.card()?.risk).toBe("high");
    const widened = t.comments().find((b) => b.includes("Write scope widened"));
    expect(widened).toContain("**Protected:** .github/workflows/ci.yml (.github/**)");
    expect(widened).toContain("require no approval for high risk");

    await t.later(10_000);
    await t.bite();
    expect(t.card()?.status).toBe("done");
    expect(await t.failure()).toBeUndefined();
  });

  it("sends it to the digest without widening its scope when high risk needs approval", async () => {
    const t = await recovering(["high"]);
    await t.bite();
    expect(t.card()?.status).toBe("blocked");
    expect(t.card()?.writeScope).toEqual(["src/**"]);
    expect(t.comments().some((b) => b.includes("Write scope widened"))).toBe(false);
    await t.later(3_600_000);
    expect(t.card()?.status).toBe("blocked");
    expect((await t.failure())?.detail).toContain("cause out_of_scope");
  });
});

/**
 * The late check of a card's doc drift (runner/findings.ts): a protected doc of the change that the fang reports as
 * drift joins its scope when high risk needs no approval, and stays a finding otherwise.
 */
describe("doc drift the fang reports on a protected doc of its change", () => {
  const FIXTURE = join(import.meta.dirname, "../../test/fixtures/docscope");
  const GUIDE = "docs/guide.md";
  const UPDATED = "# Guide\n\nA failed job is tried `retryLimit` times (5) before it is reported.\n";

  function write(root: string, path: string, content: string): void {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }

  async function drifting(approvalRisks: Array<"low" | "medium" | "high">) {
    const heard: string[] = [];
    const drift = { title: "Guide is stale", path: GUIDE, detail: "It still says 3.", kind: "bug" };
    const t = setup({
      respond: (o, text) => {
        if (o.level === "planner") {
          const card = newCard("APP-1", { writeScope: ["config/**"] });
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [card] })}\n\`\`\``;
        }
        if (o.level === "investigator") return approve;
        const turn = heard.push(text) - 1;
        if (turn === 0) {
          write(o.cwd, "config/settings.yaml", "jobs:\n  retryLimit: 5\n  queueName: default\n");
          return report("done", { lessons: [], findings: [drift] });
        }
        write(o.cwd, GUIDE, UPDATED);
        return report("done", { lessons: [] });
      },
    });
    // The guide is protected in this project.
    t.settings.update({ quality: { approvalRisks }, scope: { projects: { app: [GUIDE] } } });
    cpSync(FIXTURE, t.code, { recursive: true });
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "fixture");
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    return { ...t, heard, card: () => t.backend.cards.get("app/APP-1") };
  }

  it("adds the protected doc to the scope, raises the card to high risk and has the fang fix it here", async () => {
    const t = await drifting([]);
    expect(t.heard[1]).toContain("fix it here: the file is in your scope");
    expect(t.card()?.writeScope).toContain(GUIDE);
    expect(t.card()?.risk).toBe("high");
    const widened = t.backend.comments.find((c) => c.body.startsWith("### scope widened for docs"))?.body;
    expect(widened).toContain(`**Protected:** ${GUIDE} (${GUIDE})`);
    expect([...t.backend.cards.keys()]).toEqual(["app/APP-1"]);
    expect(t.card()?.status).toBe("done");
  });

  it("keeps the protected doc a finding when high risk needs approval", async () => {
    const t = await drifting(["high"]);
    expect(t.card()?.writeScope).not.toContain(GUIDE);
    expect(t.heard).toHaveLength(1);
    expect(t.backend.cards.size).toBe(2);
  });
});
