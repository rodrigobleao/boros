import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart } from "../../../test/heart-setup";

afterEach(stopHeart);

describe("a run that changes nothing", () => {
  const EVIDENCE = "README.md:1 already holds the heading; test 'shows the heading' covers it";
  const claim = [{ criterion: 1, evidence: EVIDENCE }];

  /** One card whose fang changes no file; `verifier` answers the check of its claim. */
  async function unchangedCard({
    alreadyDone,
    confirmed = true,
    acceptance = ["it works"],
  }: {
    alreadyDone?: unknown;
    confirmed?: boolean | null;
    acceptance?: string[];
  }) {
    const checked: string[] = [];
    const env = setup({
      respond: (opts) => {
        if (opts.level === "planner") return "ok";
        if (opts.level === "investigator") {
          if (!opts.instructions.includes("You are the boros review verifier")) return approve;
          checked.push(opts.instructions);
          if (confirmed === null) return "I cannot tell.";
          const findings = [{ finding: 1, confirmed, why: confirmed ? "it is there" : "not in the code" }];
          return `\`\`\`boros-verification\n${JSON.stringify({ findings })}\n\`\`\``;
        }
        return report("done", { alreadyDone });
      },
    });
    const card = { ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-08T00:00:00Z" };
    await env.backend.createCard(env.heart.projects.get("app"), Card.parse({ ...card, acceptance }));
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
    const status = async () => (await env.heart.cards(env.heart.projects.get("app")))[0]?.status;
    const comments = () => env.backend.comments.map((c) => c.body).join("\n");
    return { ...env, status, comments, checked };
  }

  it("ends done, quoting the evidence, with no pull request", async () => {
    const t = await unchangedCard({ alreadyDone: claim });

    expect(await t.status()).toBe("done");
    expect(t.comments()).toContain("already satisfied");
    expect(t.comments()).toContain(EVIDENCE);
    expect(t.backend.prs).toEqual([]);
    expect(t.checked[0]).toContain(EVIDENCE);
  });

  it("does not list an already-satisfied card as merged in the digest", async () => {
    const t = await unchangedCard({ alreadyDone: claim });

    expect(await t.status()).toBe("done");
    const digest = await t.heart.digestOf("app");
    expect(digest.items.filter((i) => i.kind === "merged")).toEqual([]);
  });

  it("stops as no_changes when the check rejects the claim", async () => {
    const t = await unchangedCard({ alreadyDone: claim, confirmed: false });

    expect(await t.status()).toBe("blocked");
    expect(t.comments()).toContain("No changes were produced.");
    expect(t.comments()).toContain("not in the code");
    expect(t.heart.recovery.get("app", "APP-1")?.cause).toBe("no_changes");
  });

  it("stops as no_changes when the check gives no readable answer", async () => {
    const t = await unchangedCard({ alreadyDone: claim, confirmed: null });

    expect(await t.status()).toBe("blocked");
    expect(t.heart.recovery.get("app", "APP-1")?.cause).toBe("no_changes");
  });

  it("stops as no_changes without checking a claim that misses a criterion", async () => {
    const t = await unchangedCard({ alreadyDone: claim, acceptance: ["it works", "it is fast"] });

    expect(await t.status()).toBe("blocked");
    expect(t.checked).toEqual([]);
    expect(t.heart.recovery.get("app", "APP-1")?.cause).toBe("no_changes");
  });

  it("stops as no_changes without the claim", async () => {
    const t = await unchangedCard({});

    expect(await t.status()).toBe("blocked");
    expect(t.checked).toEqual([]);
    expect(t.heart.recovery.get("app", "APP-1")?.cause).toBe("no_changes");
  });
});
