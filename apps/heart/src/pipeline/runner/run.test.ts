import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, newCard, report, setup, stopHeart, until } from "../../../test/heart-setup";
import type { Db } from "../../db/database";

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

interface Phase {
  phase: string;
  state: string;
  attempt: number;
  session: string | null;
  runtime: string | null;
  model: string | null;
}

/** What the fake head answers: one card, APP-1. */
const PLAN = `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;

/** The card's phase events, oldest first. */
function phases(db: Db): Phase[] {
  return db
    .all<{ data: string }>(
      "SELECT data FROM events WHERE project = 'app' AND card = 'APP-1' AND kind = 'card.phase_changed' ORDER BY seq",
    )
    .map((row) => JSON.parse(row.data) as Phase);
}

describe("the runner's phases on the card timeline (HEART-165)", () => {
  it("records a fang session, a review and a merge as intervals of their own", async () => {
    const t = setup({
      respond: (opts) => {
        if (opts.level === "planner") return PLAN;
        if (opts.level === "investigator") return approve;
        return report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();

    const seen = phases(t.db);
    for (const phase of ["fang", "review", "merge"]) {
      // A wait for CI inside the merge ends it and starts it again, so a phase may have several stretches.
      const started = seen.filter((p) => p.phase === phase && p.state === "started").length;
      expect(started).toBeGreaterThan(0);
      expect(seen.filter((p) => p.phase === phase && p.state === "ended")).toHaveLength(started);
    }
    const fang = seen.find((p) => p.phase === "fang");
    expect(fang?.attempt).toBe(1);
    expect(fang?.session).toMatch(/\S/);
    expect(fang?.runtime).toMatch(/\S/);
  });

  it("records a fang session, a review, a fix, a wait for CI, a merge and a quota pause, each with who did it and the attempt", async () => {
    const clock = { at: Date.now() };
    let refusals = 1;
    let reviews = 0;
    const t = setup(
      {
        respond: (opts, text) => {
          if (opts.level === "planner") return PLAN;
          if (opts.level === "investigator") {
            if (!text.startsWith("Review the change now")) return "no verification";
            return reviews++ === 0
              ? '```boros-verdict\n{"verdict":"request_changes","findings":["src/a.ts: say more"]}\n```'
              : approve;
          }
          const fixing = text.includes("The review requested changes");
          mkdirSync(join(opts.cwd, "src"), { recursive: true });
          writeFileSync(join(opts.cwd, "src/a.ts"), fixing ? "a, more\n" : "a\n");
          return report("done", { lessons: [] });
        },
        quota: (opts) =>
          opts.level !== "planner" && opts.level !== "investigator" && refusals-- > 0
            ? { resetsAt: new Date(clock.at + 3_600_000).toISOString() }
            : undefined,
      },
      undefined,
      { now: () => new Date(clock.at) },
    );
    t.settings.update({ feast: { quotaRetryMinutes: 15 } });
    // CI is still running when the merge first looks: the runner waits for it.
    t.backend.checkStates = ["pending", "pending", "success"];
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.wakeups.get("app", "APP-1")?.consumedAt === null);
    clock.at += 32 * 60_000;
    await t.heart.tick();
    await t.heart.idle();

    expect((await t.heart.cards(t.heart.projects.get("app")))[0]?.status).toBe("done");
    const seen = phases(t.db);
    // No stretch of time is two phases: a phase starts only once the one before it has ended.
    let open: string | null = null;
    for (const p of seen) {
      if (p.state === "started") {
        expect(open).toBeNull();
        open = p.phase;
      } else {
        expect(open).toBe(p.phase);
        open = null;
      }
    }
    expect(open).toBeNull();
    expect([...new Set(seen.map((p) => p.phase))].sort()).toEqual([
      "ci",
      "fang",
      "fix",
      "merge",
      "quota",
      "review",
    ]);
    expect(seen.map((p) => p.attempt)).toEqual(seen.map(() => 1));
    // An agent's phase names its session and what it ran on; the heart's own waits and merge name none.
    for (const p of seen.filter((p) => ["fang", "fix", "review"].includes(p.phase))) {
      expect(p.session).toMatch(/\S/);
      expect(p.runtime).toBe("fake");
      expect(p.model).toMatch(/\S/);
    }
    const first = (phase: string) => seen.find((p) => p.phase === phase);
    expect(first("fix")?.session).toBe(first("fang")?.session);
    expect(first("review")?.session).not.toBe(first("fang")?.session);
    expect(first("quota")?.session).toBe(first("fang")?.session);
    expect(first("ci")?.session).toBeNull();
    // The fix is the turn between the two reviews.
    const order = seen.filter((p) => p.state === "started").map((p) => p.phase);
    expect(order.indexOf("fix")).toBeGreaterThan(order.indexOf("review"));
    expect(order.lastIndexOf("review")).toBeGreaterThan(order.indexOf("fix"));
  });

  it("ends a fang phase for a quota pause, which is a phase of its own, and starts it again after", async () => {
    const clock = { at: Date.now() };
    let refusals = 1;
    const t = setup(
      {
        respond: (opts) => {
          if (opts.level === "planner") return PLAN;
          if (opts.level === "investigator") return approve;
          return report("done", { lessons: [] });
        },
        quota: (opts) =>
          opts.level !== "planner" && opts.level !== "investigator" && refusals-- > 0
            ? { resetsAt: new Date(clock.at + 3_600_000).toISOString() }
            : undefined,
        writes: { "src/a.ts": "a\n" },
      },
      undefined,
      { now: () => new Date(clock.at) },
    );
    t.settings.update({ feast: { quotaRetryMinutes: 15 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.wakeups.get("app", "APP-1")?.consumedAt === null);
    clock.at += 32 * 60_000;
    await t.heart.tick();
    await t.heart.idle();

    const order = phases(t.db).map((p) => `${p.phase}:${p.state}`);
    const pause = order.indexOf("quota:started");
    expect(pause).toBeGreaterThan(-1);
    // The refused turn is over before the pause starts, and the pause is over before the next turn starts.
    expect(order[pause - 1]).toBe("fang:ended");
    expect(order[pause + 1]).toBe("quota:ended");
    expect(order[pause + 2]).toBe("fang:started");
  });

  it("ends the phases a stopped heart left open when the card runs again", async () => {
    const t = setup({
      respond: (opts) =>
        opts.level === "planner"
          ? PLAN
          : opts.level === "investigator"
            ? approve
            : report("done", { lessons: [] }),
      writes: { "src/a.ts": "a\n" },
    });
    await createCards(t.heart, []);
    t.heart.events.append({
      kind: "card.phase_changed",
      project: "app",
      card: "APP-1",
      actor: "fang",
      data: { phase: "fang", state: "started", attempt: 1, session: "s-old", runtime: "claude", model: null },
    });
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();

    const old = phases(t.db).filter((p) => p.session === "s-old");
    expect(old.map((p) => p.state)).toEqual(["started", "ended"]);
  });
});
