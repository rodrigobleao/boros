import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  approve,
  chatSays,
  createCards,
  git,
  newCard,
  replaceHeart,
  report,
  setup,
  stopHeart,
  until,
} from "../test/heart-setup";
import { tempDir } from "../test/temp";
import type { CardsBackend, MemoryBackend } from "./core/backend";
import { Heart } from "./heart";
import { triageRows } from "./heart/blocked-triage";
import type { ReleaseHost } from "./release/host";
import { FakeAdapter } from "./runtimes/fake";
import type { AgentSession, LlmCall, StartOptions } from "./runtimes/types";
import { AGED_ROUNDS } from "./scheduler/select";
import { MemoryKeyStore } from "./secrets/keys";
import { KeyProxy } from "./secrets/proxy";
import { createApp } from "./server/app";
import { PRICE_TABLE_VERSION } from "./usage/prices";

afterEach(stopHeart);

describe("heart end to end (fake agents, real git)", () => {
  it("tells the fang and the reviewer which named cards are already merged", async () => {
    const env = setup({
      respond: (opts) => {
        if (opts.level === "investigator") return approve;
        return report("done");
      },
      writes: { "src/b.ts": "b\n" },
    });
    // APP-1 merged by squash: one new commit on main, whatever its branch held.
    writeFileSync(join(env.code, "src/a.ts"), "a\n");
    git(env.code, "add", "-A");
    git(env.code, "commit", "-qm", "feat(APP-1): first part");
    const sha = git(env.code, "rev-parse", "--short", "HEAD").trim();
    const project = env.heart.projects.get("app");
    const stored = (id: string, extra: Partial<Card>) =>
      Card.parse({ ...newCard(id), project: "app", createdAt: "2026-12-05T00:00:00Z", ...extra });
    await env.backend.createCard(project, stored("APP-1", { status: "done" }));
    await env.backend.createCard(
      project,
      stored("APP-2", { status: "ready", acceptance: ["Once APP-1 is merged, the second part works"] }),
    );

    await env.heart.command("app", "bite", "APP-2");
    await env.heart.idle();
    const fang = env.fake.sessions.find((o) => o.level === "executor");
    const chew = env.fake.sessions.find((o) => o.level === "investigator");
    expect(fang?.instructions).toContain(`- APP-1 Card APP-1: done, merged into main as ${sha}`);
    expect(chew?.instructions).toContain(`- APP-1 Card APP-1: done, merged into main as ${sha}`);
  });

  it("names a new card's branch and pull request after its issue (ADR 0035)", async () => {
    const env = setup({
      respond: (o) => (o.level === "investigator" ? approve : report("done")),
      writes: { "src/reset.ts": "reset\n" },
    });
    const card = { ...newCard("web#1", { title: "Password reset" }), project: "app", status: "ready" };
    await env.backend.createCard(
      env.heart.projects.get("app"),
      Card.parse({ ...card, createdAt: "2026-12-05" }),
    );
    // The in-memory backend declares only three parameters: the title and body are read from the call itself.
    const opened = vi.spyOn(env.backend, "openPullRequest");
    await env.heart.command("app", "bite", "web#1");
    await env.heart.idle();
    expect(env.backend.prs[0]?.branch).toBe("feat/1-password-reset");
    const [, , , , title, body] = (opened.mock.calls[0] ?? []) as unknown[];
    expect(title).toBe("feat: Password reset");
    expect(String(body).split("\n")[0]).toBe("Closes #1");
  });

  it("creates cards from a head action, bites one, reviews, merges and digests", async () => {
    const {
      heart: h,
      backend,
      code,
    } = setup({
      respond: (opts) => {
        if (opts.level === "planner") {
          return `Here is the plan.\n\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
        }
        if (opts.level === "investigator") return approve;
        return report("done", {
          lessons: ["remember Y", { text: "general Z", scope: "general", applies: ["react"] }],
        });
      },
      writes: { "src/feature.ts": "export const feature = 1;\n" },
    });
    h.projects.upsert({
      slug: "boros-prey",
      name: "Prey",
      repos: [{ name: "boros-prey", path: code, github: "me/boros-prey" }],
    });
    await createCards(h, []);
    expect([...backend.cards.values()].map((c) => c.id)).toEqual(["APP-1"]);

    const reply = await h.command("app", "bite");
    expect(reply).toContain("APP-1");
    await h.idle();

    expect(backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(backend.prs).toHaveLength(1);
    expect(backend.prs[0]?.merged).toBe(true);
    expect(backend.prs[0]?.branch).toBe("feat/APP-1-card-app-1");
    // The card's branch never touches the lessons file: the heart keeps the lesson for the lessons pull request.
    const files = git(code, "diff", "--name-only", "main...feat/APP-1-card-app-1");
    expect(files.trim()).toBe("src/feature.ts");
    // The card report goes to the issue; general lessons become a high-risk card in the prey.
    expect(backend.comments.some((c) => c.card === "APP-1" && c.body.includes("did it"))).toBe(true);
    const proposal = backend.cards.get("boros-prey/CAT-1");
    expect(proposal?.risk).toBe("high");
    expect(proposal?.acceptance.join(" ")).toContain("general Z");
    // The merge is recorded as evidence for the prey (first pass: approved in round one, no escalation).
    expect(h.prey.evidence().size).toBe(0); // the repository had adopted nothing yet
  });

  it("blocks a card that writes outside its scope", async () => {
    const { heart: h, backend } = setup({
      respond: (opts) =>
        opts.level === "planner"
          ? `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-2", { writeScope: ["src/auth/**"] })] })}\n\`\`\``
          : opts.level === "investigator"
            ? approve
            : report("done"),
      writes: { "src/other/x.ts": "x\n" },
    });
    await createCards(h, []);
    await h.command("app", "bite");
    await h.idle();
    expect(backend.cards.get("app/APP-2")?.status).toBe("blocked");
    expect(backend.comments[0]?.body).toMatch(/outside the write scope/);
    expect(backend.prs).toHaveLength(0);
  });

  it("pauses on a one-way door's final step and continues with the user's answer", async () => {
    let asked = false;
    const { heart: h, backend } = setup({
      respond: (opts, text) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-3")] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        if (!asked) {
          asked = true;
          return report("needs_decision", {
            question: "Which library?",
            options: ["a", "b"],
            recommendation: "a",
            irreversible: true,
          });
        }
        expect(text).toContain("use a");
        return report("done");
      },
      writes: { "src/lib.ts": "1\n" },
    });
    await createCards(h, []);
    await h.command("app", "bite");
    await until(() => backend.cards.get("app/APP-3")?.status === "needs_decision");
    expect(backend.cards.get("app/APP-3")?.status).toBe("needs_decision");
    const fang = h.sessions.list("app").find((s) => s.kind === "fang");
    expect(fang).toBeDefined();
    await h.chat(fang?.id ?? "", "use a");
    await h.idle();
    expect(backend.cards.get("app/APP-3")?.status).toBe("done");
  });

  it("waits for approval on high-risk cards", async () => {
    const { heart: h, backend } = setup({
      respond: (opts) =>
        opts.level === "planner"
          ? `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-4", { risk: "high" })] })}\n\`\`\``
          : opts.level === "investigator"
            ? approve
            : report("done"),
      writes: { "src/pay.ts": "1\n" },
    });
    await createCards(h, []);
    await h.command("app", "bite");
    await until(() => backend.cards.get("app/APP-4")?.status === "awaiting_approval");
    expect(backend.cards.get("app/APP-4")?.status).toBe("awaiting_approval");
    expect(backend.prs[0]?.merged).toBe(false);
    expect(h.runner.approve("app", "APP-4")).toBe(true);
    await h.idle();
    expect(backend.prs[0]?.merged).toBe(true);
  });

  const highRisk = () =>
    setup({
      respond: (opts) =>
        opts.level === "planner"
          ? `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-4", { risk: "high" })] })}\n\`\`\``
          : opts.level === "investigator"
            ? approve
            : report("done"),
      writes: { "src/pay.ts": "1\n" },
    });

  it("shows an approved card merging until its merge ends, and takes a second approve as a no-op", async () => {
    const { heart: h, backend } = highRisk();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const merge = backend.merge.bind(backend);
    backend.merge = async (...args: Parameters<MemoryBackend["merge"]>) => {
      await held;
      await merge(...args);
    };
    await createCards(h, []);
    await h.command("app", "bite");
    await until(() => backend.cards.get("app/APP-4")?.status === "awaiting_approval");
    expect(h.runner.approve("app", "APP-4")).toBe(true);
    await until(() => backend.cards.get("app/APP-4")?.status === "merging");
    expect(h.runner.isMerging("app", "APP-4")).toBe(true);
    // A double tap, a second device or a retried request: ok, and nothing else happens.
    expect(h.runner.approve("app", "APP-4")).toBe(true);
    release();
    await h.idle();
    expect(backend.cards.get("app/APP-4")?.status).toBe("done");
    expect(backend.prs.filter((p) => p.merged)).toHaveLength(1);
    expect(h.runner.isMerging("app", "APP-4")).toBe(false);
  });

  it("moves an approved card out of merging with the reason when its merge fails", async () => {
    const { heart: h, backend } = highRisk();
    backend.checkStates = ["failure"];
    await createCards(h, []);
    await h.command("app", "bite");
    await until(() => backend.cards.get("app/APP-4")?.status === "awaiting_approval");
    h.runner.approve("app", "APP-4");
    await h.idle();
    expect(backend.cards.get("app/APP-4")?.status).toBe("blocked");
    expect(backend.prs[0]?.merged).toBe(false);
    expect(
      backend.comments.some((c) => c.card === "APP-4" && c.body.includes("CI failed on the pull request.")),
    ).toBe(true);
    expect(h.runner.isMerging("app", "APP-4")).toBe(false);
  });

  it("eats independent cards in parallel and stops when nothing is left", async () => {
    const { heart: h, backend } = setup({
      respond: (opts) =>
        opts.level === "planner"
          ? `\`\`\`boros-action\n${JSON.stringify({
              action: "create_cards",
              cards: [
                newCard("APP-5", { writeScope: ["src/a/**"] }),
                newCard("APP-6", { writeScope: ["src/b/**"] }),
              ],
            })}\n\`\`\``
          : opts.level === "investigator"
            ? approve
            : report("done"),
      writes: { "src/a/a.ts": "a\n", "src/b/b.ts": "b\n" },
    });
    await createCards(h, []);
    await h.command("app", "eat");
    expect(h.runningCards().length).toBe(2);
    await h.idle();
    await h.tick();
    const statuses = [...backend.cards.values()].map((c) => c.status);
    // Both fake fangs write both files; the scope check blocks each one's out-of-scope file.
    expect(statuses.every((s) => s === "blocked" || s === "done")).toBe(true);
  });
});

describe("run summaries (UI-35)", () => {
  it("sends an eat's summary when the eat ends: merged and blocked cards, with cause and boros's action", async () => {
    const { heart: h, backend } = setup({
      respond: (opts) =>
        opts.level === "planner"
          ? `\`\`\`boros-action\n${JSON.stringify({
              action: "create_cards",
              cards: [
                newCard("APP-5", { writeScope: ["src/a/**"] }),
                newCard("APP-6", { writeScope: ["src/b/**"] }),
              ],
            })}\n\`\`\``
          : opts.level === "investigator"
            ? approve
            : report("done"),
      // Each card writes its own files. APP-6 also writes a protected file outside its scope, which stops it with no
      // automatic retry of its cause: a retry would move the cards after the summary is frozen, whenever its backoff
      // ran out.
      writes: (opts): Record<string, string> =>
        opts.cwd.endsWith("APP-5") ? { "src/a/a.ts": "a\n" } : { "src/b/b.ts": "b\n", "AGENTS.md": "x\n" },
    });
    await createCards(h, []);
    await h.command("app", "eat");
    await h.idle();
    // Blocked-card triage (#1278) schedules APP-6 a retry on its branch, which keeps the eat on (FIX-207): the retry is
    // not what this test is about, so it is taken back once triage is done.
    await until(() => triageRows(h, "app", "APP-6").some((r) => r.step === "done"));
    h.recovery.clearPending("app", "APP-6");
    await h.tick();
    await until(() => h.notifier.list().some((n) => n.event === "eat.finished"));
    const url = h.notifier.list().find((n) => n.event === "eat.finished")?.url ?? "";
    const id = Number(/^\/p\/app\/runs\/(\d+)$/.exec(url)?.[1]);
    const summary = await h.runs.summary("app", id);
    const cards = [...backend.cards.values()];
    const ids = (status: string) =>
      cards
        .filter((c) => c.status === status)
        .map((c) => c.id)
        .sort();
    expect(ids("done")).toEqual(["APP-5"]);
    expect(ids("blocked")).toEqual(["APP-6"]);
    expect(summary?.merged.map((m) => m.card)).toEqual(["APP-5"]);
    expect(summary?.blocked.map((b) => b.card)).toEqual(["APP-6"]);
    for (const b of summary?.blocked ?? []) {
      expect(b.cause).not.toBe("no reason recorded");
      expect(b.action).not.toBe("");
    }
    expect(h.runs.unseen().map((r) => r.id)).toEqual([id]);
  });
});

describe("scheduling safety", () => {
  it("never runs two cards with overlapping scopes at once when files are not shared", async () => {
    const { heart: h, settings } = setup({
      respond: (opts) =>
        opts.level === "planner"
          ? `\`\`\`boros-action\n${JSON.stringify({
              action: "create_cards",
              cards: [
                newCard("APP-7", { writeScope: ["src/auth/**"] }),
                newCard("APP-8", { writeScope: ["src/auth/reset/**"] }),
              ],
            })}\n\`\`\``
          : opts.level === "investigator"
            ? approve
            : report("done"),
      writes: { "src/auth/reset/r.ts": "r\n" },
    });
    settings.update({ scheduler: { sharedFileConcurrency: 1 } });
    await createCards(h, []);
    await h.command("app", "eat");
    expect(h.runningCards()).toHaveLength(1);
    await h.idle();
  });

  it("runs two cards that share a file at once, and still holds back a second migration with the reason in rattle", async () => {
    const { heart: h } = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({
            action: "create_cards",
            cards: [
              newCard("APP-7", { writeScope: ["src/auth/**"] }),
              newCard("APP-8", { writeScope: ["src/auth/reset/**"] }),
              newCard("APP-9", { writeScope: ["db/migrations/**"] }),
              newCard("APP-10", { writeScope: ["db/migrations/0002.sql"] }),
            ],
          })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        return report("done");
      },
      writes: { "src/auth/reset/r.ts": "r\n" },
    });
    await createCards(h, []);
    await h.command("app", "eat");
    expect(h.runningCards().sort()).toEqual(["app/APP-7", "app/APP-8", "app/APP-9"]);
    expect(await h.command("app", "rattle")).toContain(
      "- waits: APP-10: it must not share db/migrations/0002.sql with APP-9: exclusive path (waited 1 round)",
    );
    await h.idle();
  });

  it("keeps the files of a card that waits for exclusive files for it, on every path that starts a card (FIX-99)", async () => {
    const env = setup({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      // Inside every card's write scope.
      writes: { "src/heart.test.ts": "x\n" },
    });
    const project = env.heart.projects.get("app");
    const seed = (id: string, status: Card["status"], extra: Partial<Card>, createdAt: string) =>
      env.backend.createCard(
        project,
        Card.parse({ ...newCard(id, { type: "fix", ...extra }), project: "app", createdAt, status }),
      );
    const lease = (id: string, globs: string[]) =>
      env.db.run(
        "INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', ?, ?, '2026-12-09')",
        id,
        JSON.stringify(globs.map((glob) => ({ repo: "web", glob }))),
      );
    // FIX-80 was running when the heart restarted: it is resumed by the next tick, if it may start.
    await seed("FIX-80", "in_progress", { writeScope: ["src/heart.test.ts"] }, "2026-12-07T00:00:00Z");
    lease("FIX-80", ["src/heart.test.ts"]);
    expect(await env.heart.recover()).toEqual(["app/FIX-80"]);
    // FIX-23 holds heart.ts; the refactor HEART-106 waits for it and has aged; FIX-69 would take heart.test.ts.
    await seed("FIX-23", "in_progress", { writeScope: ["src/heart.ts"] }, "2026-12-04T00:00:00Z");
    lease("FIX-23", ["src/heart.ts"]);
    await seed(
      "HEART-106",
      "ready",
      { type: "refactor", writeScope: ["src/heart.ts", "src/heart.test.ts"] },
      "2026-12-05T00:00:00Z",
    );
    await seed("FIX-69", "ready", { writeScope: ["src/heart.test.ts"] }, "2026-12-06T00:00:00Z");
    for (let round = 0; round <= AGED_ROUNDS; round++)
      env.heart.scopeWaits.round("app", new Map([["HEART-106", "waits for FIX-23"]]));

    // bite <id> does not take a reserved file.
    expect(await env.heart.command("app", "bite", "FIX-69")).toContain(
      "FIX-69 cannot start yet: src/heart.test.ts is reserved for HEART-106 until FIX-23 ends",
    );
    // Neither eat nor the resume of FIX-80 does, and the status says why.
    await env.heart.command("app", "eat");
    expect(env.heart.runningCards()).toEqual([]);
    const rattle = await env.heart.command("app", "rattle");
    for (const id of ["FIX-69", "FIX-80"])
      expect(rattle).toContain(
        `- waits: ${id}: src/heart.test.ts is reserved for HEART-106 until FIX-23 ends (HEART-106 waited 3 rounds)`,
      );

    // FIX-23 ends: HEART-106 starts first, before the cards that waited behind it.
    env.db.run("DELETE FROM leases WHERE card_id = 'FIX-23'");
    const fix23 = env.backend.cards.get("app/FIX-23");
    if (!fix23) throw new Error("FIX-23 not seeded");
    await env.backend.setStatus(project, fix23, "done");
    // The seeded FIX-23 was only a lease, so the eat ended with nothing running: eat again.
    await env.heart.command("app", "eat");
    expect(env.heart.runningCards()).toEqual(["app/HEART-106"]);
    await env.heart.idle();
    expect(env.backend.cards.get("app/HEART-106")?.status).toBe("done");
  });

  it("stops an agent that repeats the same tool call", async () => {
    const { heart: h } = setup({
      tools: (turn) =>
        turn === 0 ? Array.from({ length: 3 }, () => ({ name: "Bash", summary: "npm test" })) : [],
    });
    const head = h.head("app");
    await h.chat(head.id, "hello");
    const texts = h.sessions.messages(head.id).map((m) => m.text);
    expect(texts.some((t) => t.startsWith("Stopped: the same tool call repeated 3 times"))).toBe(true);
    // The next turn is answered normally, not by the interrupted turn's late result.
    await h.chat(head.id, "again");
    expect(h.sessions.messages(head.id).at(-1)?.text).toBe("ack: again");
  });

  it("keeps cards that were running in progress after a restart, saying they resume (HEART-22)", async () => {
    const {
      heart: h,
      backend,
      db,
    } = setup({
      respond: (opts) =>
        opts.level === "planner"
          ? `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-9")] })}\n\`\`\``
          : "still working",
    });
    await createCards(h, []);
    const project = h.projects.get("app");
    const card = backend.cards.get("app/APP-9");
    if (!card) throw new Error("card not created");
    await backend.setStatus(project, card, "in_progress");
    db.run(
      "INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', 'APP-9', '[]', '2026-01-01')",
    );
    expect(await h.recover()).toEqual(["app/APP-9"]);
    expect(backend.cards.get("app/APP-9")?.status).toBe("in_progress");
    expect(
      backend.comments.some((c) => c.card === "APP-9" && c.body.includes("boros is resuming this card")),
    ).toBe(true);
    expect(h.leases()).toEqual([]);
    expect(h.sessions.list("app").every((s) => s.state === "ended")).toBe(true);
  });

  it("releases a blocked card's lease after a restart and leaves it blocked", async () => {
    const { heart: h, backend, db } = setup({});
    const project = h.projects.get("app");
    await backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-9"),
        project: "app",
        createdAt: "2026-12-06T00:00:00Z",
        status: "blocked",
      }),
    );
    db.run(
      "INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', 'APP-9', '[]', '2026-01-01')",
    );
    expect(await h.recover()).toEqual([]);
    expect(backend.cards.get("app/APP-9")?.status).toBe("blocked");
    expect(h.leases()).toEqual([]);
  });

  it("blocks a card whose run throws after its pull request opened and reports the error", async () => {
    const env = setup({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/a.ts": "a\n" },
    });
    // The step after the review fails the way the reviewer's session did on UI-26.
    env.backend.checks = async () => {
      throw new Error("ENOSPC: no space left on device");
    };
    const problems: string[] = [];
    const reportProblem = env.heart.reportProblem.bind(env.heart);
    env.heart.reportProblem = async (e, where) => {
      problems.push(e instanceof Error ? e.message : String(e));
      await reportProblem(e, where);
    };
    const project = env.heart.projects.get("app");
    await env.backend.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-06T00:00:00Z", status: "ready" }),
    );
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("blocked");
    expect(env.backend.comments.at(-1)?.body).toContain("ENOSPC");
    expect(problems.some((m) => m.includes("ENOSPC"))).toBe(true);
    expect(env.heart.leases()).toEqual([]);
  });

  it("starts the cards a crash interrupted again ahead of new cards, without an eat or a bite", async () => {
    const env = setup({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/a.ts": "a\n" },
    });
    env.settings.update({ scheduler: { maxAgents: 1 } });
    const project = env.heart.projects.get("app");
    const seed = (id: string, status: Card["status"], writeScope: string[]) =>
      env.backend.createCard(
        project,
        Card.parse({
          ...newCard(id, { writeScope }),
          project: "app",
          createdAt: "2026-12-08T00:00:00Z",
          status,
        }),
      );
    // APP-1 is new and first in Ready; APP-2 was running when the heart crashed (its lease is still there).
    await seed("APP-1", "ready", ["src/one/**"]);
    await seed("APP-2", "in_progress", ["src/**"]);
    env.db.run(
      "INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', 'APP-2', '[]', '2026-12-08')",
    );
    expect(await env.heart.recover()).toEqual(["app/APP-2"]);
    expect(env.heart.economy.eatState("app").state).toBe("idle");
    await env.heart.tick();
    expect(env.heart.runningCards()).toEqual(["app/APP-2"]);
    await env.heart.idle();
    expect(env.backend.cards.get("app/APP-2")?.status).toBe("done");
    // The project did not eat: the new card waits for the user.
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("ready");
    expect(env.heart.economy.eatState("app").state).toBe("idle");
  });

  it("starts the cards a crash interrupted only in free slots; the others wait for one", async () => {
    const env = setup({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: (opts) => ({ [`src/${opts.cwd.split("/").at(-1)}/a.ts`]: "a\n" }),
    });
    env.settings.update({ scheduler: { maxAgents: 1 } });
    const project = env.heart.projects.get("app");
    for (const id of ["APP-1", "APP-2"])
      await env.backend.createCard(
        project,
        Card.parse({
          ...newCard(id, { writeScope: [`src/${id}/**`] }),
          project: "app",
          createdAt: "2026-12-08T00:00:00Z",
          status: "in_progress",
        }),
      );
    expect((await env.heart.recover()).sort()).toEqual(["app/APP-1", "app/APP-2"]);
    await env.heart.tick();
    expect(env.heart.runningCards()).toHaveLength(1);
    // The second takes the slot the first frees, still without an eat or a bite.
    await until(
      () =>
        env.backend.cards.get("app/APP-1")?.status === "done" &&
        env.backend.cards.get("app/APP-2")?.status === "done",
    );
    await env.heart.idle();
  });

  it("keeps a card a crash interrupted waiting while a running card holds an overlapping write scope", async () => {
    const env = setup({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: (opts) => ({ [`src/${opts.cwd.split("/").at(-1)}/a.ts`]: "a\n" }),
    });
    // Strict overlap rules (FIX-87): any shared file waits.
    env.settings.update({ scheduler: { maxAgents: 2, sharedFileConcurrency: 1 } });
    const project = env.heart.projects.get("app");
    // Both were running when the heart crashed; their scopes overlap, so they never ran at the same time.
    for (const [id, scope] of [
      ["APP-1", "src/**"],
      ["APP-2", "src/APP-2/**"],
    ] as const)
      await env.backend.createCard(
        project,
        Card.parse({
          ...newCard(id, { writeScope: [scope] }),
          project: "app",
          createdAt: "2026-12-08T00:00:00Z",
          status: "in_progress",
        }),
      );
    expect((await env.heart.recover()).sort()).toEqual(["app/APP-1", "app/APP-2"]);
    await env.heart.tick();
    // A slot is free, but the second one waits for the first's write scope.
    expect(env.heart.runningCards()).toHaveLength(1);
    await until(
      () =>
        env.backend.cards.get("app/APP-1")?.status === "done" &&
        env.backend.cards.get("app/APP-2")?.status === "done",
    );
    await env.heart.idle();
  });

  it("keeps the cards a crash interrupted waiting while the disk is low", async () => {
    const env = setup(
      { respond: (opts) => (opts.level === "investigator" ? approve : report("done")) },
      undefined,
      {
        freeDiskGb: 1,
      },
    );
    const project = env.heart.projects.get("app");
    await env.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1"),
        project: "app",
        createdAt: "2026-12-08T00:00:00Z",
        status: "in_progress",
      }),
    );
    expect(await env.heart.recover()).toEqual(["app/APP-1"]);
    await env.heart.tick();
    await env.heart.tick();
    expect(env.heart.runningCards()).toEqual([]);
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("in_progress");
  });

  it("reports a card list it cannot read while resuming a card after a restart", async () => {
    const env = setup({ respond: (opts) => (opts.level === "investigator" ? approve : report("done")) });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1"),
        project: "app",
        createdAt: "2026-12-08T00:00:00Z",
        status: "in_progress",
      }),
    );
    expect(await env.heart.recover()).toEqual(["app/APP-1"]);
    const problems: string[] = [];
    env.heart.reportProblem = async (_e, where) => {
      problems.push(where ?? "");
    };
    // The project does not eat, so only the resume reads its card list.
    const cards = env.heart.cards.bind(env.heart);
    let failing = true;
    env.heart.cards = async (p) => {
      if (failing) throw new Error("the card cache cannot be read");
      return cards(p);
    };
    await env.heart.tick();
    expect(problems.some((w) => w.includes("resume APP-1"))).toBe(true);
    expect(env.heart.runningCards()).toEqual([]);
    // Once the list reads again, the card resumes.
    failing = false;
    await env.heart.tick();
    expect(env.heart.runningCards()).toEqual(["app/APP-1"]);
    await env.heart.idle();
  });

  it("keeps a card a restart interrupted ahead of new cards when an eating project's list cannot be read", async () => {
    const env = setup({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: (opts) => ({ [`src/${opts.cwd.split("/").at(-1)}/a.ts`]: "a\n" }),
    });
    env.settings.update({ scheduler: { maxAgents: 1 } });
    const project = env.heart.projects.get("app");
    // APP-2 is new and first in Ready; APP-1 was running when the heart stopped.
    for (const [id, status] of [
      ["APP-2", "ready"],
      ["APP-1", "in_progress"],
    ] as const)
      await env.backend.createCard(
        project,
        Card.parse({
          ...newCard(id, { writeScope: [`src/${id}/**`] }),
          project: "app",
          createdAt: "2026-12-08T00:00:00Z",
          status,
        }),
      );
    expect(await env.heart.recover()).toEqual(["app/APP-1"]);
    env.heart.reportProblem = async () => {};
    env.heart.economy.setEat("app", "eating", null);
    const cards = env.heart.cards.bind(env.heart);
    let failing = true;
    env.heart.cards = async (p) => {
      if (failing) throw new Error("the card cache cannot be read");
      return cards(p);
    };
    await env.heart.tick();
    expect(env.heart.runningCards()).toEqual([]);
    // Once the list reads again, the interrupted card still takes the only slot before the new one.
    failing = false;
    await env.heart.tick();
    expect(env.heart.runningCards()).toEqual(["app/APP-1"]);
    await env.heart.idle();
  });

  it("never starts again a card the user cancelled after the restart", async () => {
    const env = setup({ respond: (opts) => (opts.level === "investigator" ? approve : report("done")) });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1"),
        project: "app",
        createdAt: "2026-12-08T00:00:00Z",
        status: "in_progress",
      }),
    );
    expect(await env.heart.recover()).toEqual(["app/APP-1"]);
    const card = env.backend.cards.get("app/APP-1");
    if (!card) throw new Error("card not created");
    await env.backend.setStatus(project, card, "cancelled");
    await env.heart.tick();
    expect(env.heart.runningCards()).toEqual([]);
    // Moved back to Ready later, it waits for an eat or a bite like any card.
    await env.backend.setStatus(project, card, "ready");
    await env.heart.tick();
    expect(env.heart.runningCards()).toEqual([]);
  });

  it("forgets a card a restart interrupted when its project is removed before the next tick", async () => {
    const env = setup({ respond: (opts) => (opts.level === "investigator" ? approve : report("done")) });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1"),
        project: "app",
        createdAt: "2026-12-08T00:00:00Z",
        status: "in_progress",
      }),
    );
    expect(await env.heart.recover()).toEqual(["app/APP-1"]);
    // The user removes the project between the restart and the first tick.
    const list = env.heart.projects.list.bind(env.heart.projects);
    env.heart.projects.list = () => list().filter((p) => p.slug !== "app");
    await env.heart.tick();
    expect(env.heart.runningCards()).toEqual([]);
    // Registered again later, the card is no longer resumed by itself: the next restart finds it orphaned.
    env.heart.projects.list = list;
    await env.heart.tick();
    expect(env.heart.runningCards()).toEqual([]);
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("in_progress");
  });

  it("resumes an orphaned review card with no lease at boot, keeping its status (HEART-22)", async () => {
    const env = setup({ respond: () => "still working" });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1"),
        project: "app",
        createdAt: "2026-12-06T00:00:00Z",
        status: "review",
      }),
    );
    await env.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-2"),
        project: "app",
        createdAt: "2026-12-06T00:00:00Z",
        status: "awaiting_approval",
      }),
    );
    expect((await env.heart.recover()).sort()).toEqual(["app/APP-1", "app/APP-2"]);
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("review");
    expect(env.backend.cards.get("app/APP-2")?.status).toBe("awaiting_approval");
  });

  it("strikes: ports a reference implementation pinned to a commit", async () => {
    const source = tempDir("src");
    git(source, "init", "-q", "-b", "main");
    mkdirSync(join(source, "src/store"), { recursive: true });
    writeFileSync(join(source, "src/store/index.ts"), "export const store = 1;\n");
    git(source, "add", "-A");
    git(source, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "store");
    const sha = git(source, "rev-parse", "HEAD").trim();

    const {
      heart: h,
      backend,
      fake,
    } = setup(
      {
        respond: (opts, text) => {
          if (opts.level === "planner" && text === "plan") {
            return `\`\`\`boros-action\n${JSON.stringify({ action: "fetch_reference", github: "me/source" })}\n\`\`\``;
          }
          if (opts.level === "planner") {
            return `\`\`\`boros-action\n${JSON.stringify({
              action: "create_cards",
              cards: [newCard("APP-7", { references: [{ github: "me/source", sha, paths: ["src/store"] }] })],
            })}\n\`\`\``;
          }
          if (opts.level === "investigator") return approve;
          return report("done");
        },
        writes: { "src/store.ts": "export const store = 1;\n" },
      },
      () => source,
    );
    await createCards(h, []);
    expect(backend.cards.get("app/APP-7")?.references[0]?.sha).toBe(sha);
    await h.command("app", "bite");
    await h.idle();
    expect(backend.cards.get("app/APP-7")?.status).toBe("done");
    const fangOpts = fake.sessions.find((o) => o.level === "executor");
    const refDir = fangOpts?.readDirs.find((d) => d.includes("me__source@"));
    expect(refDir).toBeDefined();
    expect(fangOpts?.instructions).toContain(`me/source@${sha.slice(0, 12)}`);
    // The head was told which prey items fit, and runs read-only in the project's own repository.
    const headOpts = fake.sessions.find((o) => o.level === "planner");
    expect(headOpts?.instructions).toContain("conventional-commits (process 1.0.0)");
    expect(headOpts?.sandbox.writable).toEqual([]);
  });

  it("coils an existing repository without touching it", async () => {
    const { heart: h, code } = setup({
      respond: () =>
        `\`\`\`boros-action\n${JSON.stringify({
          action: "register_project",
          slug: "legacy",
          name: "Legacy",
          repos: [{ name: "web", path: code, github: "me/legacy" }],
        })}\n\`\`\``,
    });
    const before = git(code, "status", "--porcelain") + git(code, "log", "--oneline");
    await h.chat(h.head(null).id, "coil my legacy app");
    expect(h.projects.get("legacy").repos[0]?.path).toBe(code);
    expect(git(code, "status", "--porcelain") + git(code, "log", "--oneline")).toBe(before);
  });

  it("refuses cards for another project, except proposals to the prey", async () => {
    const {
      heart: h,
      backend,
      code,
    } = setup({
      respond: (_o, text) =>
        `\`\`\`boros-action\n${JSON.stringify({
          action: "create_cards",
          // The user's message, after any facts the heart puts before it.
          project: text.split("\n").at(-1),
          cards: [newCard("CAT-9", { writeScope: ["recipes/store/**"] })],
        })}\n\`\`\``,
    });
    h.projects.upsert({
      slug: "boros-prey",
      name: "Prey",
      repos: [{ name: "boros-prey", path: code, github: "me/boros-prey" }],
    });
    h.projects.upsert({
      slug: "other",
      name: "Other",
      repos: [{ name: "web", path: code, github: "me/other" }],
    });
    const head = h.head("app");
    await h.chat(head.id, "other");
    expect(chatSays(h, head.id, "only create cards in its own project")).toBe(true);
    expect(backend.cards.has("other/CAT-9")).toBe(false);
    await h.chat(head.id, "boros");
    expect(backend.cards.has("boros/CAT-9")).toBe(false);
    await h.chat(head.id, "boros-prey");
    expect(backend.cards.get("boros-prey/CAT-9")?.risk).toBe("high");
  });
});

describe("results of immediate head actions", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
  const createCard = (id: string) => ({ action: "create_cards", cards: [newCard(id)] });

  /** A head that answers `next` with the given text; `heard` is what it received. */
  function headSaying(referenceUrl?: (github: string) => string) {
    const heard: string[] = [];
    let next = "ok";
    const env = setup(
      {
        respond: (_opts, text) => {
          heard.push(text);
          const answer = next;
          next = "ok";
          return answer;
        },
      },
      referenceUrl,
    );
    const head = env.heart.head("app");
    const say = async (answer: string) => {
      next = answer;
      await env.heart.chat(head.id, "do it");
    };
    /** The chat as a reload shows it. */
    const chat = () =>
      env.heart.sessions
        .messages(head.id)
        .filter((m) => m.role === "system")
        .map((m) => m.text);
    const nextTurn = async () => {
      await env.heart.chat(head.id, "and then?");
      return heard.at(-1) ?? "";
    };
    return { ...env, head, say, chat, nextTurn };
  }

  it("keeps a rejected create_cards in the chat and tells the head", async () => {
    const t = headSaying();
    await t.say(block({ action: "create_cards", cards: [newCard("APP-1"), newCard("APP-1")] }));

    const reason = "failed: card id(s) repeated in one action: APP-1";
    expect(
      t.chat().some((m) => m.startsWith("Action create_cards (APP-1, APP-1)") && m.includes(reason)),
    ).toBe(true);
    expect(await t.nextTurn()).toContain(reason);
  });

  it("records which cards were created and tells the head", async () => {
    const t = headSaying();
    await t.say(block(createCard("APP-1")));
    const created = t.chat().find((m) => m.startsWith("Created 1 card(s): APP-1 (#1)"));
    expect(created).toContain("may undo it (U-1)");
    expect(await t.nextTurn()).toContain("- Created 1 card(s): APP-1 (#1)");
  });

  it("names the card that failed and the cards created before it", async () => {
    const t = headSaying();
    const create = t.backend.createCard.bind(t.backend);
    t.backend.createCard = async (project, card) => {
      if (card.id === "APP-2") throw new Error("GitHub is down");
      return create(project, card);
    };
    await t.say(block({ action: "create_cards", cards: [newCard("APP-1"), newCard("APP-2")] }));
    expect(await t.nextTurn()).toMatch(
      /failed: creating APP-2: GitHub is down.*Created before the failure: APP-1/,
    );
  });

  it("names the action and the offending card of a block that fails validation", async () => {
    const t = headSaying();
    await t.say(
      block({ action: "create_cards", cards: [newCard("APP-1"), { ...newCard("APP-2"), title: 7 }] }),
    );
    const rejected = t
      .chat()
      .find((m) => m.startsWith("Action create_cards (APP-2) rejected: cards.1.title"));
    expect(rejected).toBeDefined();
    expect(await t.nextTurn()).toContain(`- ${rejected}`);
  });

  it("names the action of a block that is not valid JSON", async () => {
    const t = headSaying();
    await t.say('```boros-action\n{"action": "cancel_card", "card": "APP-7",}\n```');
    const rejected = t.chat().find((m) => m.startsWith("Action cancel_card (APP-7) rejected: invalid JSON"));
    expect(rejected).toBeDefined();
    expect(await t.nextTurn()).toContain(`- ${rejected}`);
  });

  it("records an adopted project and tells the head", async () => {
    const t = headSaying();
    await t.say(
      block({
        action: "register_project",
        slug: "legacy",
        name: "Legacy",
        repos: [{ name: "web", path: t.code, github: "me/legacy" }],
      }),
    );
    expect(t.chat()).toContain("Project legacy adopted. Its repositories were not touched.");
    expect(await t.nextTurn()).toContain("- Project legacy adopted.");
  });

  it("keeps a failed reference fetch in the chat and tells the head", async () => {
    const t = headSaying(() => "/nonexistent/repository");
    await t.say(block({ action: "fetch_reference", github: "me/source" }));
    const failed = t.chat().find((m) => m.startsWith("Action fetch_reference failed: "));
    expect(failed).toBeDefined();
    expect(await t.nextTurn()).toContain("- Action fetch_reference failed: ");
  });

  it("tells the head when an action approved with Face ID fails", async () => {
    const t = headSaying();
    t.heart.projects.upsert({
      slug: "app",
      name: "App",
      repos: [{ name: "web", path: join(t.root, "gone"), github: "me/app" }],
    });
    await t.say(block({ action: "release", version: "v1.0.0", notes: "first" }));
    const pending = t.heart.listPendingActions()[0];
    await expect(t.heart.approveAction(pending?.id ?? "")).rejects.toThrow();
    expect(await t.nextTurn()).toContain("- Release v1.0.0 — failed: ");
  });

  it("tells the head when a release approved with Face ID succeeds", async () => {
    const t = headSaying();
    await t.say(block({ action: "release", version: "v1.0.0", notes: "first" }));
    await t.heart.approveAction(t.heart.listPendingActions()[0]?.id ?? "");
    expect(t.chat()).toContain("Released v1.0.0.");
    expect(await t.nextTurn()).toContain("- Released v1.0.0.");
  });
});

describe("write requests for protected paths", () => {
  const SKILL = ".claude/skills/systematic-debugging/SKILL.md";
  const preyCopy = { prey: "systematic-debugging@1.0.0" };
  const writeReport = (write: unknown) => report("write_request", { write, lessons: [] });

  /** A fang that sends the given write requests, one per turn, then finishes. */
  async function bite(asks: unknown[], extra: Partial<Card> = {}, writes: Record<string, string> = {}) {
    const heard: string[] = [];
    const env = setup({
      respond: (opts, text) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1", { writeScope: [".claude/skills/**", "src/**"], ...extra })] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        heard.push(text);
        const ask = asks[heard.length - 1];
        return ask ? writeReport(ask) : report("done", { lessons: [] });
      },
      writes,
    });
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    const status = () => env.backend.cards.get("app/APP-1")?.status;
    const fang = () => env.heart.sessions.list("app").find((s) => s.kind === "fang")?.id ?? "";
    const waiting = () =>
      until(() => status() === "needs_decision" && env.heart.listPendingActions().length > 0);
    return { ...env, heard, status, fang, waiting };
  }

  const branch = "chore/APP-1-card-app-1";
  const committed = (code: string) => git(code, "ls-tree", "-r", "--name-only", branch).split("\n");

  const authored = { files: [{ path: SKILL, content: "# our own debugging skill\n" }] };

  it("copies an item identical to the prey without asking (ADR 0013)", async () => {
    const t = await bite([preyCopy], { type: "chore" });
    await t.heart.idle();
    expect(t.heard[1]).toContain(`The heart copied and committed these files:\n- ${SKILL}`);
    expect(t.status()).toBe("done");
    expect(committed(t.code)).toContain(SKILL);
    expect(t.heart.notifier.list().some((n) => n.event === "card.needs_decision")).toBe(false);
  });

  it("waits for biometric approval of authored files, then writes, commits and resumes the fang", async () => {
    const t = await bite([authored], { type: "chore" });
    await t.waiting();
    const [pending] = t.heart.listPendingActions();
    expect(pending).toMatchObject({
      project: "app",
      confirm: "biometric",
      action: {
        action: "write_request",
        request: {
          card: "APP-1",
          label: "written by the fang",
          diff: expect.stringContaining("+# our own debugging skill"),
        },
      },
    });
    expect(t.heart.notifier.list().some((n) => n.event === "card.needs_decision")).toBe(true);
    const fang = t.heart.runner.fangOf("app", "APP-1");
    expect(fang).not.toBeNull();
    expect(pending?.sessionId).toBe(fang);
    expect(committed(t.code)).not.toContain(SKILL);

    // Without biometric confirmation the API refuses and nothing happens.
    const passkeys = { valid: () => true, elevated: () => false };
    const { app } = createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: passkeys as never,
      uiDist: join(t.root, "no-ui"),
      settingsRepo: t.paths.settingsRepo,
    });
    const denied = await app.request(`/api/actions/${pending?.id}/approve`, { method: "POST" });
    expect(denied.status).toBe(403);
    expect(t.heart.listPendingActions()).toHaveLength(1);

    await t.heart.approveAction(pending?.id ?? "");
    await t.heart.idle();
    expect(t.heard[1]).toContain(`wrote and committed these files:\n- ${SKILL}`);
    expect(t.status()).toBe("done");
    expect(committed(t.code)).toContain(SKILL);
    expect(t.heart.listPendingActions()).toEqual([]);
  });

  it("links the approval notification to the card in its project", async () => {
    const t = await bite([authored], { type: "chore" });
    await t.waiting();
    expect(t.heart.notifier.list()).toContainEqual(
      expect.objectContaining({ title: "APP-1 needs your approval", url: "/p/app/fang/APP-1" }),
    );
    await t.heart.approveAction(t.heart.listPendingActions()[0]?.id ?? "");
    await t.heart.idle();
  });

  it("writes nothing when the user rejects, and tells the fang", async () => {
    const t = await bite(
      [{ files: [{ path: ".claude/skills/mine/SKILL.md", content: "mine\n" }] }],
      { type: "chore" },
      {
        "src/a.ts": "a\n",
      },
    );
    await t.waiting();
    const { app } = createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(t.root, "no-ui"),
      settingsRepo: t.paths.settingsRepo,
    });
    const id = t.heart.listPendingActions()[0]?.id;
    expect((await app.request(`/api/actions/${id}/reject`, { method: "POST" })).status).toBe(200);
    await t.heart.idle();
    expect(t.heard[1]).toContain("The user rejected your write_request. Nothing was written.");
    expect(committed(t.code)).toContain("src/a.ts");
    expect(committed(t.code)).not.toContain(".claude/skills/mine/SKILL.md");
  });

  it("never takes a chat message as approval", async () => {
    const t = await bite([authored], { type: "chore" }, { "src/a.ts": "a\n" });
    await t.waiting();
    await t.heart.chat(t.fang(), "yes, approved");
    await t.heart.idle();
    expect(t.heard[1]).toContain("did not approve your write_request");
    expect(t.heard[1]).toContain("yes, approved");
    expect(committed(t.code)).not.toContain(SKILL);
  });

  it("keeps a reply to a pending write request in the fang's history as the user's message", async () => {
    const t = await bite([authored], { type: "chore" }, { "src/a.ts": "a\n" });
    await t.waiting();
    await t.heart.chat(t.fang(), "keep it out");
    await t.heart.idle();
    expect(t.heart.sessions.messages(t.fang())).toContainEqual(
      expect.objectContaining({ role: "user", text: "keep it out" }),
    );
  });

  it("rejects an invalid request without asking and resumes the fang with the reason", async () => {
    const t = await bite(
      [{ files: [{ path: ".claude/settings.json", content: "{}" }] }],
      { type: "chore" },
      {
        "src/a.ts": "a\n",
      },
    );
    await t.heart.idle();
    expect(t.heard[1]).toContain("rejected");
    expect(t.heard[1]).toContain("settings file");
    expect(t.heart.notifier.list().some((n) => n.event === "card.needs_decision")).toBe(false);
    expect(t.status()).toBe("done");
  });

  it("blocks a fang that keeps sending invalid requests", async () => {
    const bad = { files: [{ path: "src/a.ts", content: "a" }] };
    const t = await bite([bad, bad, bad], { type: "chore" });
    await t.heart.idle();
    expect(t.status()).toBe("blocked");
    expect(t.heard).toHaveLength(2);
  });

  it("asks the user, with the diff, before a prey copy would overwrite local changes", async () => {
    const t = await bite([preyCopy], { type: "chore" }, { [SKILL]: "# our own version\n" });
    await until(() => t.status() === "needs_decision");
    await until(() => t.heart.sessions.get(t.fang())?.state === "waiting_user");
    expect(t.heart.listPendingActions()).toEqual([]);
    expect(t.backend.comments[0]?.body).toContain("-# our own version");
    expect(t.heart.sessions.messages(t.fang()).some((m) => m.text.includes("-# our own version"))).toBe(true);
    await t.heart.chat(t.fang(), "keep ours");
    await t.heart.idle();
    expect(t.heard[1]).toContain("Nothing was written. The user answered: keep ours");
    expect(git(t.code, "show", `${branch}:${SKILL}`)).toBe("# our own version\n");
  });
});

describe("boros's own releases (HEART-64)", () => {
  /**
   * boros's project, cloned from a bare origin, with a release host over that origin: a release pull request merges by
   * moving main to its branch, tags are origin's.
   */
  function releasing(now: Date) {
    const root = tempDir("release");
    const origin = join(root, "origin.git");
    const seed = join(root, "seed");
    mkdirSync(seed);
    git(root, "init", "-q", "--bare", "-b", "main", origin);
    git(seed, "init", "-q", "-b", "main");
    git(seed, "config", "user.name", "t");
    git(seed, "config", "user.email", "t@t");
    writeFileSync(join(seed, "README.md"), "# boros\n");
    git(seed, "add", "-A");
    git(seed, "commit", "-qm", "chore: init");
    git(seed, "remote", "add", "origin", origin);
    git(seed, "push", "-q", "origin", "main");
    const repo = join(root, "boros");
    git(root, "clone", "-q", origin, repo);
    git(repo, "config", "user.name", "t");
    git(repo, "config", "user.email", "t@t");
    const commit = (title: string) => {
      git(seed, "pull", "-q", "--rebase", "origin", "main");
      writeFileSync(join(seed, "merged.txt"), `${title}\n`);
      git(seed, "add", "-A");
      git(seed, "commit", "-qm", title);
      git(seed, "push", "-q", "origin", "main");
    };
    const prs: Array<{ number: number; head: string; title: string }> = [];
    const releases = new Map<string, string>();
    const host: ReleaseHost = {
      checks: async () => "success",
      openPullRequest: async (_repo, head, _base, title) => {
        prs.push({ number: prs.length + 1, head, title });
        return { number: prs.length, url: `https://github.test/pull/${prs.length}` };
      },
      pullRequestState: async () => "open",
      closePullRequest: async () => {},
      merge: async (_repo, number) => {
        const pr = prs.find((p) => p.number === number);
        if (!pr) throw new Error(`no pull request #${number}`);
        git(origin, "update-ref", "refs/heads/main", `refs/heads/${pr.head}`);
      },
      mergeCommit: async () => git(origin, "rev-parse", "main").trim(),
      tagCommit: async () => null,
      createTag: async (_repo, tag, sha) => {
        git(origin, "tag", tag, sha);
      },
      hasRelease: async (_repo, tag) => releases.has(tag),
      createRelease: async (_repo, tag, notes) => {
        releases.set(tag, notes);
      },
    };
    const clock = { now };
    const env = setup(
      {
        respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
        writes: { "notes/a.md": "a\n" },
      },
      undefined,
      { now: () => clock.now, release: { host, checksTimeoutMs: 0 } },
    );
    env.heart.projects.upsert({
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: repo, github: "me/boros" }],
    });
    const project = env.heart.projects.get("boros");
    const merge = env.backend.merge.bind(env.backend);
    // MemoryBackend.merge drops the title: the squash commit is named after it, as on GitHub.
    Object.assign(env.backend, {
      merge: async (...[p, card, pr, title]: Parameters<CardsBackend["merge"]>) => {
        await merge(p, card, pr);
        commit(title);
      },
    });
    const add = (id: string, type: Card["type"]) =>
      env.backend.createCard(
        project,
        Card.parse({
          ...newCard(id, { repo: "boros", type, writeScope: ["notes/**"] }),
          project: "boros",
          createdAt: "2026-12-08T00:00:00Z",
          status: "ready",
        }),
      );
    const status = (id: string) => env.backend.cards.get(`boros/${id}`)?.status;
    const settled = async () => {
      await env.heart.releases?.settled();
    };
    return { ...env, origin, commit, prs, releases, clock, add, status, settled };
  }

  it("cuts a patch release for a FIX card merged into boros once its batch window closes (FIX-230)", async () => {
    // Long before the daily release time.
    const t = releasing(new Date(2026, 11, 9, 8, 0));
    await t.add("FIX-1", "fix");
    await t.heart.command("boros", "bite", "FIX-1");
    await until(() => t.status("FIX-1") === "done");
    await t.heart.idle();
    await t.heart.tick();
    await t.settled();
    expect(t.prs).toEqual([]);
    expect(t.heart.releases?.patchBatch()?.merges).toBe(1);

    // release.patchBatchMinutes (60 by default) later, the batch goes out.
    t.clock.now = new Date(2026, 11, 9, 9, 0);
    await t.heart.tick();
    await until(() => t.releases.size > 0 || t.prs.length > 0);
    await t.settled();
    expect(t.prs.map((p) => p.title)).toEqual(["chore(release): v0.1.0"]);
    expect(t.releases.get("v0.1.0")).toContain("### Fixed\n\n- Card FIX-1 (FIX-1)");
    expect(git(t.origin, "show", "main:CHANGELOG.md")).toContain("## [0.1.0]");
    expect(git(t.origin, "rev-parse", "v0.1.0").trim()).toBe(git(t.origin, "rev-parse", "main").trim());
  });

  it("does not release a feature card at once: it waits for the daily release", async () => {
    const t = releasing(new Date(2026, 11, 9, 8, 0));
    await t.add("HEART-1", "feat");
    await t.heart.command("boros", "bite", "HEART-1");
    await until(() => t.status("HEART-1") === "done");
    await t.heart.tick();
    await t.settled();
    expect(t.prs).toEqual([]);

    // The daily release time passes: one release that day, not two.
    t.clock.now = new Date(2026, 11, 9, 18, 30);
    await t.heart.tick();
    await t.settled();
    expect([...t.releases.keys()]).toEqual(["v0.1.0"]);
    t.commit("feat: another");
    t.clock.now = new Date(2026, 11, 9, 21, 0);
    await t.heart.tick();
    await t.settled();
    expect(t.prs).toHaveLength(1);
  });

  it("releases nothing on a later tick when main has only chores", async () => {
    const t = releasing(new Date(2026, 11, 9, 19, 0));
    t.commit("docs: readme");
    await t.heart.tick();
    await t.settled();
    expect(t.prs).toEqual([]);
  });
});

describe("API keys through the heart's proxy (HEART-57)", () => {
  const KEY = "sk-known-fake-key-0a1b2c3d4e5f60718293a4b5";
  const endpoint = {
    baseUrl: "https://api.example.com",
    urlEnv: "REMOTE_BASE_URL",
    tokenEnv: "REMOTE_API_KEY",
  };

  /** A runtime that calls its model through the proxy URL and token of its environment before each turn. */
  class ProxyCallingAdapter extends FakeAdapter {
    constructor(private readonly proxy: KeyProxy) {
      super({ respond: () => "hello from the remote model" });
    }

    override start(opts: StartOptions): AgentSession {
      const inner = super.start(opts);
      let chain = Promise.resolve();
      return {
        ...inner,
        send: (text) => {
          chain = chain.then(async () => {
            const url = opts.sandbox.env[endpoint.urlEnv];
            const token = opts.sandbox.env[endpoint.tokenEnv] ?? "";
            await (
              await this.proxy.handle(
                new Request(`${url}/v1/messages`, {
                  method: "POST",
                  headers: { "x-api-key": token },
                  body: text,
                }),
              )
            ).text();
            inner.send(text);
          });
        },
      };
    }
  }

  function filesText(dir: string): string {
    let text = "";
    for (const name of readdirSync(dir)) {
      if (name === ".git") continue;
      const path = join(dir, name);
      text += statSync(path).isDirectory() ? filesText(path) : readFileSync(path, "utf8");
    }
    return text;
  }

  it("runs a head chat on an API key AI and writes the key into no environment, transcript or log", async () => {
    const t = setup({});
    const upstream: string[] = [];
    const proxy = new KeyProxy({
      keys: new MemoryKeyStore({ "remote-a": KEY }),
      forward: async (url, init) => {
        upstream.push(`${url} ${new Headers(init.headers).get("x-api-key")}`);
        return new Response("{}");
      },
      serve: async () => ({ url: "http://127.0.0.1:7999", close: () => {} }),
    });
    await proxy.listen();
    const adapter = new ProxyCallingAdapter(proxy);
    stopHeart();
    const h = new Heart({ ...t.heart.d, adapters: { fake: adapter }, apiKeys: proxy });
    replaceHeart(h);
    t.settings.update({
      ais: [
        {
          id: "remote-a",
          runtime: "fake",
          model: "remote-model",
          family: "remotes",
          authKind: "apiKey",
          capabilities: {
            toolUse: true,
            contextWindow: 200_000,
            reasoning: true,
            sandbox: true,
            web: false,
            resume: true,
          },
          endpoint,
          roles: ["head"],
          riskCeiling: "high",
        },
        ...t.settings.get().ais,
      ],
    });
    const head = h.head("app");
    const turn = await h.sessions.send(head.id, "hello");
    expect(turn).toMatchObject({ isError: false, text: "hello from the remote model" });
    h.sessions.end(head.id);
    // The provider got the key: the checks below are not vacuous.
    expect(upstream).toEqual([`https://api.example.com/v1/messages ${KEY}`]);
    expect(adapter.sessions[0]?.sandbox.env[endpoint.urlEnv]).toBe("http://127.0.0.1:7999");
    expect(JSON.stringify(adapter.sessions)).not.toContain(KEY);
    expect(Object.values(process.env).join("\n")).not.toContain(KEY);
    expect(filesText(t.paths.home)).not.toContain(KEY);
    expect(filesText(t.code)).not.toContain(KEY);
    for (const { name } of t.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'"))
      expect(JSON.stringify(t.db.all(`SELECT * FROM "${name}"`))).not.toContain(KEY);
    expect(t.logged.join("\n")).not.toContain(KEY);
  });
});

describe("a provider cost far from the price table (FIX-45)", () => {
  it("notifies heart.problem once for each model, naming the price table version", async () => {
    const call: LlmCall = {
      provider: "anthropic",
      responseModel: null,
      latencyMs: 700,
      inputTokens: 1_000,
      outputTokens: 200,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheCreation1hInputTokens: 0,
      reasoningOutputTokens: 0,
      webSearchRequests: 0,
    };
    const models = ["claude-sonnet-5-5", "claude-opus-5-5"];
    const t = setup({
      calls: () => models.map((responseModel) => ({ ...call, responseModel })),
      models: () => models.map((model) => ({ provider: "anthropic", model, costUsd: 9, usage: call })),
    });
    const head = t.heart.head("app");
    await t.heart.sessions.send(head.id, "hello");
    await t.heart.sessions.send(head.id, "again");

    const problems = () => t.heart.notifier.list().filter((n) => n.event === "heart.problem");
    await expect.poll(() => problems().length).toBe(2);
    expect(problems().map((n) => n.title)).toEqual(Array(2).fill("Problem in usage ledger"));
    expect(
      problems()
        .map((n) => n.body.split(":")[0])
        .sort(),
    ).toEqual([
      `price table ${PRICE_TABLE_VERSION} is off for claude-opus-5-5`,
      `price table ${PRICE_TABLE_VERSION} is off for claude-sonnet-5-5`,
    ]);
  });
});
