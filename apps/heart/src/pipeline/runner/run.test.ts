import { Card, EVENT_DATA } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart, until } from "../../../test/heart-setup";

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

describe("the phases of a run (HEART-165)", () => {
  it("records the fang, the review and the merge as intervals with their session and attempt", async () => {
    const env = setup({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done", { lessons: [] })),
      writes: { "src/phase.ts": "export const phase = 1;\n" },
    });
    const card = { ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-08T00:00:00Z" };
    await env.backend.createCard(env.heart.projects.get("app"), Card.parse(card));
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();

    const rows = env.heart.d.db.all<{ actor: string; data: string }>(
      "SELECT actor, data FROM events WHERE card = 'APP-1' AND kind = 'card.phase_changed' ORDER BY seq",
    );
    const phases = rows.map((r) => ({
      actor: r.actor,
      ...EVENT_DATA["card.phase_changed"].parse(JSON.parse(r.data)),
    }));
    const names = phases.map((p) => `${p.phase}:${p.state}`);
    expect(names).toContain("fang:started");
    expect(names).toContain("review:ended");
    expect(names).toContain("merge:ended");
    // Every phase that started also ended, and each belongs to the first attempt.
    for (const phase of new Set(phases.map((p) => p.phase)))
      expect(names.filter((n) => n === `${phase}:started`)).toHaveLength(
        names.filter((n) => n === `${phase}:ended`).length,
      );
    expect(new Set(phases.map((p) => p.attempt))).toEqual(new Set([1]));
    const fang = phases.find((p) => p.phase === "fang");
    expect(fang?.session).toEqual(expect.any(String));
    expect(fang?.runtime).toBe("fake");
    expect(phases.find((p) => p.phase === "review")?.actor).toBe("chew");
  });

  it("numbers the attempt as the card's history does, counting a run from before attempts were recorded", async () => {
    const env = setup({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done", { lessons: [] })),
      writes: { "src/phase.ts": "export const phase = 1;\n" },
    });
    const card = { ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-08T00:00:00Z" };
    await env.backend.createCard(env.heart.projects.get("app"), Card.parse(card));
    // An old fang session outside every recorded run: an attempt by itself in HEART-69's history, with no attempt row.
    env.heart.d.db.run(
      `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, started_at, ended_at)
       VALUES ('old-fang', 'app', 'fang', 'ended', 'APP-1', 'APP-1', 'fake', 'standard', 'fang',
               '2026-12-01T00:00:00.000Z', '2026-12-01T01:00:00.000Z')`,
    );
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();

    const rows = env.heart.d.db.all<{ data: string }>(
      "SELECT data FROM events WHERE card = 'APP-1' AND kind = 'card.phase_changed'",
    );
    const attempts = rows.map((r) => EVENT_DATA["card.phase_changed"].parse(JSON.parse(r.data)).attempt);
    expect(attempts.length).toBeGreaterThan(0);
    expect(new Set(attempts)).toEqual(new Set([2]));
    expect(env.heart.runner.attempts.list("app", "APP-1")).toHaveLength(1);
  });

  it("appends them to the heart's own event log, so the event consumers are woken", async () => {
    const env = setup({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done", { lessons: [] })),
      writes: { "src/phase.ts": "export const phase = 1;\n" },
    });
    const card = { ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-08T00:00:00Z" };
    await env.backend.createCard(env.heart.projects.get("app"), Card.parse(card));
    // What a consumer of the heart's log sees each time an append wakes it.
    const woken = new Set<string>();
    env.heart.events.onAppend(() => {
      const last = env.heart.d.db.get<{ kind: string }>("SELECT kind FROM events ORDER BY seq DESC LIMIT 1");
      if (last) woken.add(last.kind);
    });
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();

    expect(woken).toContain("card.phase_changed");
  });

  it("stamps them with the heart's clock", async () => {
    // Frozen at the test's start: a log with its own clock would stamp later, differing times.
    const at = new Date();
    const env = setup(
      {
        respond: (opts) => (opts.level === "investigator" ? approve : report("done", { lessons: [] })),
        writes: { "src/phase.ts": "export const phase = 1;\n" },
      },
      undefined,
      { now: () => at },
    );
    const card = { ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-08T00:00:00Z" };
    await env.backend.createCard(env.heart.projects.get("app"), Card.parse(card));
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();

    const rows = env.heart.d.db.all<{ at: string }>(
      "SELECT at FROM events WHERE card = 'APP-1' AND kind = 'card.phase_changed'",
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((r) => r.at))).toEqual(new Set([at.toISOString()]));
  });

  type Row = { phase: string; state: string; actor: string };
  const phaseRows = (env: ReturnType<typeof setup>): Row[] =>
    env.heart.d.db
      .all<{ actor: string; data: string }>(
        "SELECT actor, data FROM events WHERE card = 'APP-1' AND kind = 'card.phase_changed' ORDER BY seq",
      )
      .map((r) => ({ actor: r.actor, ...EVENT_DATA["card.phase_changed"].parse(JSON.parse(r.data)) }));
  const seq = (rows: Row[]) => rows.map((r) => `${r.phase}:${r.state}`);

  it("records the fix after a review that asks for changes, and the CI wait before the merge", async () => {
    let reviews = 0;
    const finding = {
      severity: "blocking",
      file: "src/phase.ts",
      line: 1,
      summary: "wrong",
      evidence: "1: x",
    };
    const changes = `\`\`\`boros-verdict\n${JSON.stringify({ verdict: "changes", findings: [finding] })}\n\`\`\``;
    const verified = `\`\`\`boros-verification\n${JSON.stringify({ findings: [{ finding: 1, confirmed: true, why: "seen" }] })}\n\`\`\``;
    const env = setup({
      respond: (opts) => {
        if (opts.level !== "investigator") return report("done", { lessons: [] });
        if (opts.instructions.includes("You are the boros review verifier")) return verified;
        return reviews++ === 0 ? changes : approve;
      },
      writes: { "src/phase.ts": "export const phase = 1;\n" },
    });
    const card = { ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-08T00:00:00Z" };
    await env.backend.createCard(env.heart.projects.get("app"), Card.parse(card));
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();

    const names = seq(phaseRows(env));
    expect(names).toContain("fix:started");
    expect(names.indexOf("fix:started")).toBeLessThan(names.indexOf("fix:ended"));
    expect(names.indexOf("review:ended")).toBeLessThan(names.indexOf("fix:started"));
    expect(names).toContain("ci:started");
    expect(names).toContain("ci:ended");
    expect(names.indexOf("fix:ended")).toBeLessThan(names.indexOf("ci:started"));
  });

  it("records a quota refusal as a pause and goes on with the phase it interrupted", async () => {
    const clock = { at: Date.now() };
    let left = 1;
    const env = setup(
      {
        respond: (opts) => (opts.level === "investigator" ? approve : report("done", { lessons: [] })),
        quota: (opts) =>
          opts.level === "executor" && left-- > 0
            ? { resetsAt: new Date(clock.at - 1_000).toISOString() }
            : undefined,
        writes: { "src/phase.ts": "export const phase = 1;\n" },
      },
      undefined,
      { now: () => new Date(clock.at) },
    );
    env.settings.update({ feast: { quotaRetryMinutes: 0.001 } });
    const card = { ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-08T00:00:00Z" };
    await env.backend.createCard(env.heart.projects.get("app"), Card.parse(card));
    await env.heart.command("app", "bite", "APP-1");
    await until(
      () =>
        env.heart.wakeups.get("app", "APP-1")?.consumedAt === null ||
        env.backend.cards.get("app/APP-1")?.status === "done",
    );
    clock.at += 4 * 60_000;
    await env.heart.tick();
    await env.heart.idle();

    const names = seq(phaseRows(env));
    expect(names).toContain("quota:started");
    expect(names).toContain("quota:ended");
    expect(names.filter((n) => n === "quota:started")).toHaveLength(
      names.filter((n) => n === "quota:ended").length,
    );
    // The fang's phase is open again after the pause, and every phase closes by the end.
    expect(names.filter((n) => n === "fang:started").length).toBeGreaterThan(0);
    for (const phase of new Set(names.map((n) => n.split(":")[0])))
      expect(names.filter((n) => n === `${phase}:started`)).toHaveLength(
        names.filter((n) => n === `${phase}:ended`).length,
      );
    expect(names.indexOf("quota:started")).toBeLessThan(names.indexOf("quota:ended"));
  });
});
