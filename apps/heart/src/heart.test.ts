import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card, CardDetails } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "../test/temp";
import { type CardsBackend, GitHubBackend, MemoryBackend } from "./core/backend";
import { Db } from "./db/database";
import { cardToIssue } from "./github/cards";
import { FakeIssues } from "./github/fake-issues";
import { GitHub } from "./github/github";
import { Heart } from "./heart";
import { borosPaths } from "./paths";
import type { LockfileExec } from "./pipeline/recovery";
import { cwdFolderName, OFFLINE_REASON } from "./pipeline/runner";
import { CRASH_REASON, DRAIN_REASON } from "./pipeline/runner/resume";
import { FakeAdapter, type FakeScript } from "./runtimes/fake";
import type { QuotaReading } from "./runtimes/types";
import { AGED_ROUNDS } from "./scheduler/select";
import { createApp } from "./server/app";
import { SettingsStore } from "./settings/store";

const brain = join(import.meta.dirname, "../../../brain");
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString();

const report = (status: string, extra: Record<string, unknown> = {}) =>
  `Working on it.\n\`\`\`boros-report\n${JSON.stringify({ status, summary: "did it", decisions: ["used X"], lessons: ["remember Y"], ...extra })}\n\`\`\``;
const approve = '```boros-verdict\n{"verdict":"approve","findings":[]}\n```';

/** Wait for a condition instead of a fixed delay: real git is slower on some machines. */
async function until(cond: () => boolean, timeoutMs = 25_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
}

type HeartUpdate = NonNullable<ConstructorParameters<typeof Heart>[0]["update"]>;

let heart: Heart | null = null;
afterEach(() => heart?.stop());

function setup(
  script: FakeScript,
  referenceUrl?: (github: string) => string,
  extra: {
    researchTokenCap?: number;
    freeDiskGb?: number;
    agentTempDirs?: string[];
    now?: () => Date;
    /** The boros checkout the heart runs from (default: this repository, never updated). */
    repoDir?: string;
    update?: HeartUpdate;
    /** Used by the heart instead of the in-memory backend. */
    backend?: CardsBackend;
    lockfileExec?: LockfileExec;
    /** How the heart probes the internet (FIX-77). */
    connectivity?: { probe: () => Promise<boolean>; probeEveryMs?: number };
  } = {},
) {
  const root = tempDir("e2e");
  const env = {
    BOROS_HOME: join(root, "home"),
    BOROS_DEV_ROOT: join(root, "Dev"),
    BOROS_SETTINGS_DIR: join(root, "Dev/boros-settings"),
    BOROS_REPO_DIR: join(import.meta.dirname, "../../.."),
    BOROS_PREY_DIR: join(import.meta.dirname, "../test/fixtures/prey"),
  };
  // The brain stays this repository's: only the checkout the heart updates is replaced.
  const paths = { ...borosPaths(env), ...(extra.repoDir ? { repo: extra.repoDir } : {}) };
  const code = join(root, "Dev/app");
  mkdirSync(join(code, "src"), { recursive: true });
  writeFileSync(join(code, "README.md"), "# app\n");
  git(code, "init", "-q", "-b", "main");
  git(code, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "init", "--allow-empty");
  git(code, "add", "-A");
  git(code, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "readme");
  git(code, "config", "user.name", "t");
  git(code, "config", "user.email", "t@t");

  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(paths.settingsRepo, "settings.yaml"),
    changelogFile: join(paths.settingsRepo, "changelog.jsonl"),
  });
  settings.update({
    runtimes: { fake: { enabled: true } },
    roles: {
      head: [{ runtime: "fake", tier: "reasoning" }],
      fang: [{ runtime: "fake", tier: "standard" }],
      chew: [{ runtime: "fake", tier: "reasoning" }],
      planning: [{ runtime: "fake", tier: "reasoning" }],
      judge: [{ runtime: "fake", tier: "reasoning" }],
    },
    // These tests change the in-memory backend behind the heart's back: every read reconciles.
    github: { reconcileSeconds: 0 },
  });
  const fake = new FakeAdapter(script);
  const backend = new MemoryBackend();
  const db = new Db(":memory:");
  const logged: string[] = [];
  heart = new Heart({
    log: { warn: (m: string) => logged.push(`warn ${m}`) },
    paths,
    db,
    settings,
    backend: extra.backend ?? backend,
    adapters: { fake },
    signals: () => ({
      cpu: 0.1,
      memory: 0.1,
      rateLimitedRecently: false,
      mergeQueue: 0,
      freeDiskGb: extra.freeDiskGb ?? 100,
    }),
    quotaMarginMs: 0,
    // Never restart the test process, whatever this repository's checkout does.
    update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY, ...extra.update },
    referenceUrl,
    checksPollMs: 1,
    researchTokenCap: extra.researchTokenCap,
    ...(extra.lockfileExec ? { lockfileExec: extra.lockfileExec } : {}),
    // Never the runtime's real temporary folders.
    agentTempDirs: extra.agentTempDirs ?? [],
    now: extra.now,
    ...(extra.connectivity ? { connectivity: extra.connectivity } : {}),
  });
  heart.projects.upsert({
    slug: "app",
    name: "App",
    repos: [{ name: "web", path: code, github: "me/app" }],
  });
  return { heart, backend, fake, code, root, db, settings, paths, logged };
}

const newCard = (id: string, extra: Partial<Card> = {}) => ({
  id,
  title: `Card ${id}`,
  repo: "web",
  type: "feat",
  risk: "low",
  version: "v1",
  skills: ["implement-card"],
  dependsOn: [],
  consumes: [],
  produces: [],
  writeScope: ["src/**"],
  tokenBudget: 300000,
  acceptance: ["it works"],
  ...extra,
});

/** Whether a session's chat holds a message containing `text`. */
function chatSays(h: Heart, sessionId: string, text: string): boolean {
  return h.sessions.messages(sessionId).some((m) => m.text.includes(text));
}

async function createCards(h: Heart, cards: unknown[]) {
  const head = h.head("app");
  // The fake head answers "plan" with an action block (see scripts below); it runs at once (ADR 0026).
  await h.chat(head.id, "plan");
  return { head, cards };
}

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
      writes: { "src/a/a.ts": "a\n", "src/b/b.ts": "b\n" },
    });
    await createCards(h, []);
    await h.command("app", "eat");
    await h.idle();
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
    expect(summary?.merged.map((m) => m.card).sort()).toEqual(ids("done"));
    expect(summary?.blocked.map((b) => b.card).sort()).toEqual(ids("blocked"));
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

  it("puts cards that were running back in Ready after a restart", async () => {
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
    expect(backend.cards.get("app/APP-9")?.status).toBe("ready");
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
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("ready");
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
    // Registered again later, the card is no longer resumed by itself: it waits for an eat or a bite.
    env.heart.projects.list = list;
    await env.heart.tick();
    expect(env.heart.runningCards()).toEqual([]);
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("ready");
  });

  it("puts an orphaned review card with no lease back in Ready at boot", async () => {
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
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("ready");
    expect(env.backend.cards.get("app/APP-2")?.status).toBe("ready");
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

describe("the head sees and acts on cards (ADR 0012)", () => {
  const SECRET = "sk-ant-abcdefghijklmnopqrstuvwxyz0123";
  const passkeyOnly = { valid: () => true, elevated: () => false };

  /**
   * One card whose fang asks a question on its first turn and finishes once answered. The head answers each
   * message with the action named in it (see `act`).
   */
  async function waitingCard(extra: Partial<Card> = {}) {
    const heard: string[] = [];
    const headHeard: string[] = [];
    let headAction: unknown = null;
    const env = setup({
      respond: (opts, text) => {
        if (opts.level === "planner") {
          headHeard.push(text);
          if (text.endsWith("plan"))
            return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1", extra)] })}\n\`\`\``;
          return headAction ? `On it.\n\`\`\`boros-action\n${JSON.stringify(headAction)}\n\`\`\`` : "ok";
        }
        if (opts.level === "investigator") return approve;
        heard.push(text);
        return heard.length === 1
          ? `Using key ${SECRET}.\n${report("needs_decision", { question: "Which database?", options: ["sqlite", "postgres"], recommendation: "sqlite", lessons: [], irreversible: true })}`
          : report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    const status = () => env.backend.cards.get("app/APP-1")?.status;
    await until(() => status() === "needs_decision");
    const head = env.heart.head("app");
    const { app } = createApp({
      heart: env.heart,
      settings: env.settings,
      passkeys: passkeyOnly as never,
      uiDist: join(env.root, "no-ui"),
      settingsRepo: env.paths.settingsRepo,
    });
    /** The head requests an action; it waits for the user's tap. */
    const act = async (action: unknown) => {
      headAction = action;
      await env.heart.chat(head.id, "do it");
      headAction = null;
      const pending = env.heart.listPendingActions().at(-1);
      if (!pending) throw new Error("no pending action");
      return pending;
    };
    const fang = () => env.heart.sessions.list("app").find((x) => x.kind === "fang")?.id ?? "";
    const say = async (action: unknown) => {
      headAction = action;
      await env.heart.chat(head.id, "do it");
      headAction = null;
    };
    return { ...env, heard, headHeard, status, head, app, act, fang, say };
  }

  function addReadyCard(t: Awaited<ReturnType<typeof waitingCard>>): void {
    t.backend.cards.set("app/APP-2", {
      ...(t.backend.cards.get("app/APP-1") as Card),
      id: "APP-2",
      title: "Card APP-2",
      status: "ready",
      writeScope: ["lib/**"],
    });
  }

  it("writes masked status files that only heads can read, and tells the head what is stuck", async () => {
    const t = await waitingCard();
    const project = t.heart.projects.get("app");
    await t.heart.status.write(project);
    const dir = t.heart.status.dir("app");
    const cards = readFileSync(join(dir, "cards.md"), "utf8");
    expect(cards).toContain("## APP-1 Card APP-1");
    expect(cards).toContain("- status: needs_decision");
    // The head edits cards with update_card, which replaces lists: it must see them whole.
    expect(cards).toContain("- write scope: src/**");
    expect(cards).toContain("- acceptance:\n  - it works");
    expect(cards).toContain("waiting for an answer: Which database?");
    expect(cards).toMatch(/- tokens: [\d,]+ of 300,000 budget/);
    expect(cards).toContain("- changed files in the worktree: src/a.ts");
    expect(cards).toContain("- last fang report: needs_decision: did it");
    const transcript = readFileSync(join(dir, "APP-1.transcript.md"), "utf8");
    expect(transcript).toContain("Using key [REDACTED ANTHROPIC KEY]");
    expect(transcript).not.toContain(SECRET);

    // The head reads its own status folder; fangs and reviewers never read any.
    const started = t.fake.sessions;
    const fang = started.find((o) => o.level === "executor");
    expect(fang?.sandbox.deniedReads).toContain(t.paths.status);
    const head = started.filter((o) => o.level === "planner").at(-1);
    expect(head?.readDirs).toContain(dir);
    expect(head?.sandbox.deniedReads).not.toContain(t.paths.status);
    expect(head?.instructions).toContain(join(dir, "cards.md"));

    await t.heart.chat(t.head.id, "how are we?");
    expect(t.headHeard.at(-1)).toContain("Stuck cards");
    expect(t.headHeard.at(-1)).toContain("APP-1 (needs_decision): Which database?");
    // The facts reach the agent, not the user's message in the chat.
    expect(t.heart.sessions.messages(t.head.id).some((m) => m.text.includes("Stuck cards"))).toBe(false);
  });

  it("notifies a fang waiting on a one-way door's final step as time sensitive", async () => {
    const t = await waitingCard();
    const sent = t.heart.notifier.list().filter((n) => n.title === "APP-1 needs you");
    expect(sent.map((n) => [n.event, n.level])).toEqual([["card.one_way_door", "time_sensitive"]]);
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  it("serves a card's details with the live state of its fang, masking secrets", async () => {
    const t = await waitingCard({ acceptance: [`calls the API with ${SECRET}`] });
    const res = await t.app.request("/api/cards/app/APP-1");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(SECRET);
    const details = CardDetails.parse(JSON.parse(text));
    expect(details.card).toMatchObject({ id: "APP-1", status: "needs_decision" });
    expect(details.card.acceptance).toEqual(["calls the API with [REDACTED ANTHROPIC KEY]"]);
    expect(details.fang).toBe(t.fang());
    expect(details.question).toContain("Which database?");
    expect(details.error).toBeNull();
    expect(details.tokens).toBeGreaterThan(0);
    expect(details.report).toBe("needs_decision: did it");
    expect(details.changedFiles).toEqual(["src/a.ts"]);
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  it("serves null live state for a card no fang has worked on, even one only GitHub knows yet", async () => {
    const t = await waitingCard();
    t.backend.cards.set("app/APP-7", {
      ...(t.backend.cards.get("app/APP-1") as Card),
      id: "APP-7",
      status: "backlog",
      writeScope: [],
      acceptance: [],
    });
    const res = await t.app.request("/api/cards/app/APP-7");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      card: { id: "APP-7", status: "backlog" },
      fang: null,
      question: null,
      error: null,
      tokens: null,
      report: null,
      changedFiles: null,
    });
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  it("answers 404 for an unknown card or project", async () => {
    const t = await waitingCard();
    expect((await t.app.request("/api/cards/app/APP-99")).status).toBe(404);
    expect((await t.app.request("/api/cards/nope/APP-1")).status).toBe(404);
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  it("drops cards from the status files once their issue is gone", async () => {
    const t = await waitingCard();
    const project = t.heart.projects.get("app");
    t.backend.cards.set("app/APP-7", {
      ...(t.backend.cards.get("app/APP-1") as Card),
      id: "APP-7",
      status: "ready",
    });
    await t.heart.cards(project);
    t.backend.cards.delete("app/APP-7");
    await t.heart.cards(project);
    await t.heart.status.write(project);
    const cards = readFileSync(join(t.heart.status.dir("app"), "cards.md"), "utf8");
    expect(cards).toContain("## APP-1");
    expect(cards).not.toContain("APP-7");
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  it("never lets the head read a card that is gone, and warns when an action names one", async () => {
    const t = await waitingCard();
    const project = t.heart.projects.get("app");
    t.backend.cards.set("app/APP-7", {
      ...(t.backend.cards.get("app/APP-1") as Card),
      id: "APP-7",
      status: "ready",
    });
    await t.heart.status.write(project);
    await t.heart.cards(project);
    t.backend.cards.delete("app/APP-7");
    // The issue vanished on GitHub after the last write: the next head turn must not see it.
    await t.say({
      action: "update_card",
      card: "APP-1",
      reason: "like APP-7",
      changes: { tokenBudget: 400000 },
    });
    expect(readFileSync(join(t.heart.status.dir("app"), "cards.md"), "utf8")).not.toContain("APP-7");
    expect(chatSays(t.heart, t.head.id, "⚠ Not cards of this project: APP-7")).toBe(true);
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  it("runs commands typed in the head's chat without asking the head", async () => {
    const t = await waitingCard();
    t.backend.cards.set("app/APP-2", {
      ...(t.backend.cards.get("app/APP-1") as Card),
      id: "APP-2",
      title: "Card APP-2",
      status: "ready",
      writeScope: ["lib/**"],
    });
    const heardBefore = t.headHeard.length;
    await t.heart.chat(t.head.id, "eat");
    expect(t.headHeard).toHaveLength(heardBefore);
    expect(t.heart.runningCards()).toContain("app/APP-2");
    const texts = t.heart.sessions.messages(t.head.id).map((m) => `${m.role}: ${m.text}`);
    expect(texts).toContain("user: eat");
    expect(texts).toContain("system: Eating app: running APP-1, APP-2. Each one has its tab under Fangs.");
    await t.heart.chat(t.head.id, "bite APP-9");
    expect(t.heart.sessions.messages(t.head.id).at(-1)?.text).toBe("APP-9 is not a card of app.");
    await t.heart.command("app", "bask");
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  // The second stands for the message of 2026-12-08: a command written inside a sentence.
  it.each(["eat funciona como?", "eat nos cards que estão prontos, pode ser?"])(
    "runs nothing for %j: the head answers it",
    async (text) => {
      const t = await waitingCard();
      addReadyCard(t);
      await t.heart.chat(t.head.id, text);
      expect(t.headHeard.at(-1)?.endsWith(text)).toBe(true);
      expect(t.heart.runningCards()).not.toContain("app/APP-2");
      expect(chatSays(t.heart, t.head.id, "Eating app")).toBe(false);
      await t.heart.chat(t.fang(), "sqlite");
      await t.heart.idle();
    },
  );

  it.each([
    [{ command: "eat" }, "eat: Eating app: running APP-1, APP-2."],
    [{ command: "bite", card: "APP-2" }, "bite APP-2: Next: APP-2 Card APP-2"],
    [{ command: "bite", card: "APP-9" }, "bite APP-9: APP-9 is not a card of app."],
    [{ command: "bask" }, "bask: Paused: running cards finish, no new card starts."],
    [{ command: "resume" }, "resume: Nothing of app is paused for quota."],
    [{ command: "lick_all", lane: "long-term" }, "lick all long-term: No long-term backlog card"],
  ])("runs %o asked in words and gives the head its result at once", async (fields, result) => {
    const t = await waitingCard();
    addReadyCard(t);
    const heardBefore = t.headHeard.length;
    await t.say({ action: "run_command", ...fields });
    // The fake head repeats the action in its report: it must not run twice.
    expect(t.headHeard).toHaveLength(heardBefore + 2);
    expect(t.headHeard.at(-1)).toContain(result);
    expect(chatSays(t.heart, t.head.id, result)).toBe(true);
    expect(chatSays(t.heart, t.head.id, "run_command rejected")).toBe(true);
    expect(t.heart.listPendingActions()).toEqual([]);
    await t.heart.command("app", "bask");
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  it("tells the head why a command it ran failed", async () => {
    const t = await waitingCard();
    t.backend.cards.set("app/APP-2", { ...(t.backend.cards.get("app/APP-1") as Card), id: "APP-2" });
    t.heart.command = async () => {
      throw new Error("GitHub is unreachable");
    };
    await t.say({ action: "run_command", command: "eat" });
    expect(t.headHeard.at(-1)).toContain("eat failed: GitHub is unreachable");
  });

  it("offers a run button when the intent is unclear, and runs only on the tap", async () => {
    const t = await waitingCard();
    addReadyCard(t);
    const pending = await t.act({ action: "run_command", command: "eat", offer: true });
    expect(pending).toMatchObject({ confirm: "tap", summary: "Run `eat`", sessionId: t.head.id });
    expect(t.heart.runningCards()).not.toContain("app/APP-2");
    await t.heart.approveAction(pending.id);
    expect(t.heart.runningCards()).toContain("app/APP-2");
    expect(chatSays(t.heart, t.head.id, "eat: Eating app: running APP-1, APP-2.")).toBe(true);
    await t.heart.command("app", "bask");
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  it("answers a waiting fang at once, listing the reply in the digest without undo", async () => {
    const t = await waitingCard();
    await t.say({ action: "reply_fang", card: "APP-1", text: "sqlite" });
    expect(t.heart.listPendingActions()).toEqual([]);
    await t.heart.idle();
    expect(t.heard[1]).toContain("The user answered: sqlite");
    expect(t.status()).toBe("done");
    await t.heart.chat(t.head.id, "next");
    expect(t.headHeard.at(-1)).toContain("Answered APP-1's fang (U-2 in the digest).");
    const digest = await t.heart.digestOf("app");
    const reply = digest.items.find((i) => i.ref === "U-2");
    expect(reply).toMatchObject({ kind: "action", verbs: [] });
    await expect(t.heart.undo("U-2")).rejects.toThrow("cannot be undone");
  });

  it("keeps a reply to a waiting fang in its history as the user's message", async () => {
    const t = await waitingCard();
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
    expect(t.heart.sessions.messages(t.fang()).filter((m) => m.role === "user")).toEqual([
      expect.objectContaining({ text: "sqlite" }),
    ]);
  });

  it("cancels a running card at once, keeping its work on the branch, and records it for undo", async () => {
    const t = await waitingCard();
    await t.say({ action: "cancel_card", card: "APP-1", reason: "duplicate of APP-2" });
    expect(t.heart.listPendingActions()).toEqual([]);
    await t.heart.idle();
    expect(t.status()).toBe("cancelled");
    expect(t.heard).toHaveLength(1);
    expect(t.backend.comments.some((c) => c.body.includes("duplicate of APP-2"))).toBe(true);
    expect(git(t.code, "ls-tree", "-r", "--name-only", "feat/APP-1-card-app-1")).toContain("src/a.ts");
    expect(t.backend.prs).toHaveLength(0);
    expect(t.heart.undoLog.list("app").map((e) => e.action)).toEqual(["create_cards", "cancel_card"]);
  });

  it("closes a running card as done, stopping its fang and keeping its work on the branch", async () => {
    const t = await waitingCard();
    const commit = git(t.code, "rev-parse", "main").trim();
    await t.say({ action: "close_card", card: "APP-1", commit, reason: "fixed by hand" });
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.heard).toHaveLength(1);
    expect(git(t.code, "ls-tree", "-r", "--name-only", "feat/APP-1-card-app-1")).toContain("src/a.ts");
    expect(t.backend.prs).toHaveLength(0);
    expect(t.heart.undoLog.list("app").map((e) => e.action)).toEqual(["create_cards", "close_card"]);
  });

  it("updates a running card's budget and criteria, and the issue, at once", async () => {
    const t = await waitingCard();
    await t.say({
      action: "update_card",
      card: "APP-1",
      reason: "the fang needs more room",
      changes: { tokenBudget: 900000, acceptance: ["it works", "it is fast"] },
    });
    expect(t.backend.cards.get("app/APP-1")).toMatchObject({
      tokenBudget: 900000,
      acceptance: ["it works", "it is fast"],
      status: "needs_decision",
      risk: "low",
    });
    expect(t.backend.comments.at(-1)?.body).toContain("Changed: acceptance, tokenBudget.");
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
    expect(t.status()).toBe("done");
  });

  it("reports card actions on finished or unknown cards to the head, and keeps Face ID for releases", async () => {
    const t = await waitingCard();
    await t.say({ action: "cancel_card", card: "APP-9", reason: "x" });
    expect(chatSays(t.heart, t.head.id, "Action cancel_card failed: app has no card APP-9")).toBe(true);
    // Only criteria, dependencies, scope and budget can change: anything else is refused before it runs.
    await t.say({ action: "update_card", card: "APP-1", reason: "x", changes: { risk: "low" } });
    expect(t.heart.undoLog.list("app").map((e) => e.action)).toEqual(["create_cards"]);

    await t.say({ action: "release", version: "v1.0.0", notes: "first" });
    const release = t.heart.listPendingActions().at(-1);
    expect(release?.confirm).toBe("biometric");
    expect((await t.app.request(`/api/actions/${release?.id}/approve`, { method: "POST" })).status).toBe(403);
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });
});

describe("retrying a blocked card", () => {
  const BRANCH = "feat/APP-1-card-app-1";

  /**
   * One card whose first fang writes a file and reports blocked; later fangs add another file and finish. `origin`
   * adds a bare remote, so the card has a branch and a pull request there, and the first run is blocked by CI.
   */
  async function blockedCard({
    origin = false,
    later,
  }: {
    origin?: boolean;
    later?: (worktree: string) => void;
  } = {}) {
    let fangs = 0;
    let headAction: unknown = null;
    const env = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return headAction ? `\`\`\`boros-action\n${JSON.stringify(headAction)}\n\`\`\`` : "ok";
        if (opts.level === "investigator") return approve;
        fangs++;
        const first = fangs === 1;
        mkdirSync(join(opts.cwd, "src"), { recursive: true });
        if (first) writeFileSync(join(opts.cwd, "src/first.ts"), "first\n");
        else {
          later?.(opts.cwd);
          writeFileSync(join(opts.cwd, "src/second.ts"), "second\n");
        }
        return first && !origin
          ? report("blocked", { summary: "the build tool is missing" })
          : report("done");
      },
    });
    const remote = join(env.root, "origin.git");
    if (origin) {
      git(env.root, "init", "-q", "--bare", "-b", "main", remote);
      git(env.code, "remote", "add", "origin", remote);
      git(env.code, "push", "-q", "origin", "main");
      let checks = 0;
      env.backend.checks = async () => (++checks === 1 ? ("failure" as never) : "none");
    }
    const head = env.heart.head("app");
    const say = async (action: unknown) => {
      headAction = action;
      await env.heart.chat(head.id, "do it");
      headAction = null;
    };
    await say({ action: "create_cards", cards: [newCard("APP-1")] });
    await env.heart.command("app", "bite");
    await env.heart.idle();
    const { app } = createApp({
      heart: env.heart,
      settings: env.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(env.root, "no-ui"),
      settingsRepo: env.paths.settingsRepo,
    });
    const retry = (body?: unknown) =>
      app.request("/api/cards/app/APP-1/retry", {
        method: "POST",
        body: body ? JSON.stringify(body) : undefined,
        headers: { "content-type": "application/json" },
      });
    const rerun = async () => {
      await env.heart.command("app", "bite");
      await env.heart.idle();
    };
    const status = () => env.backend.cards.get("app/APP-1")?.status;
    const brief = () => env.fake.sessions.filter((o) => o.level === "executor").at(-1)?.instructions ?? "";
    const files = () => git(env.code, "ls-tree", "-r", "--name-only", BRANCH);
    return { ...env, remote, head, say, retry, rerun, status, brief, files };
  }

  it("resumes on its existing branch, telling the new fang why", async () => {
    const t = await blockedCard();
    expect(t.status()).toBe("blocked");
    expect((await t.retry({ reason: "the tool is installed now" })).status).toBe(200);
    expect(t.status()).toBe("ready");
    expect(t.backend.comments.at(-1)?.body).toContain("the tool is installed now");
    expect(t.backend.comments.at(-1)?.body).toContain(`continues on branch \`${BRANCH}\``);

    await t.rerun();
    expect(t.status()).toBe("done");
    expect(t.brief()).toContain("**Why it was blocked:** the build tool is missing");
    expect(t.brief()).toContain("**Why it is retried:** the tool is installed now");
    expect(t.files()).toContain("src/first.ts");
    expect(t.files()).toContain("src/second.ts");
  });

  it("keeps the pull request and its branch after CI failed", async () => {
    const t = await blockedCard({ origin: true });
    expect(t.status()).toBe("blocked");
    expect((await t.retry()).status).toBe(200);
    await t.rerun();
    expect(t.status()).toBe("done");
    expect(t.brief()).toContain("CI failed on the pull request.");
    expect(t.backend.prs).toHaveLength(1);
    expect(t.backend.prs[0]?.merged).toBe(true);
    const pushed = git(t.remote, "ls-tree", "-r", "--name-only", BRANCH);
    expect(pushed).toContain("src/first.ts");
    expect(pushed).toContain("src/second.ts");
  });

  it("finds the pull request opened before the heart recorded them", async () => {
    const t = await blockedCard({ origin: true });
    t.db.run("DELETE FROM kv WHERE key = 'pr:app/APP-1'");
    const before = git(t.remote, "rev-parse", BRANCH).trim();
    git(t.remote, "update-ref", "refs/pull/7/head", before);
    t.backend.openPullRequest = async () => {
      // As on GitHub, the push has already moved the pull request's head by the time it is asked for.
      const pushed = git(t.remote, "rev-parse", BRANCH).trim();
      expect(pushed).not.toBe(before);
      git(t.remote, "update-ref", "refs/pull/7/head", pushed);
      throw new Error("Validation Failed: A pull request already exists for me:branch.");
    };
    const merged: number[] = [];
    t.backend.merge = async (_p, _c, pr) => {
      merged.push(pr);
    };
    await t.retry();
    await t.rerun();
    expect(t.status()).toBe("done");
    expect(merged).toEqual([7]);
  });

  const rename = (t: Awaited<ReturnType<typeof blockedCard>>) => {
    const card = t.backend.cards.get("app/APP-1");
    if (!card) throw new Error("APP-1 is missing");
    t.backend.cards.set("app/APP-1", { ...card, title: "Renamed on GitHub" });
  };

  it("resumes on its earlier branch when the title changed while it was blocked", async () => {
    const t = await blockedCard();
    rename(t);
    await t.retry();
    expect(t.backend.comments.at(-1)?.body).toContain(`continues on branch \`${BRANCH}\``);
    await t.rerun();
    expect(t.status()).toBe("done");
    expect(t.files()).toContain("src/first.ts");
    expect(t.files()).toContain("src/second.ts");
  });

  it("resumes on its earlier branch when the title changed after the retry was requested", async () => {
    const t = await blockedCard();
    await t.retry();
    rename(t);
    await t.rerun();
    expect(t.status()).toBe("done");
    expect(t.files()).toContain("src/first.ts");
    expect(t.files()).toContain("src/second.ts");
  });

  it("finds the branch of a renamed card by its pull request when no run recorded it", async () => {
    const t = await blockedCard({ origin: true });
    t.db.run("DELETE FROM kv WHERE key = 'branch:app/APP-1'");
    rename(t);
    await t.retry();
    await t.rerun();
    expect(t.status()).toBe("done");
    expect(t.backend.prs).toHaveLength(1);
    expect(git(t.remote, "ls-tree", "-r", "--name-only", BRANCH)).toContain("src/second.ts");
  });

  it("starts from the default branch when its branch is gone, and says so on the issue", async () => {
    const t = await blockedCard();
    git(t.code, "branch", "-D", BRANCH);
    expect((await t.retry()).status).toBe(200);
    expect(t.backend.comments.at(-1)?.body).toContain("no longer exists: it starts again from the default");
    await t.rerun();
    expect(t.status()).toBe("done");
    expect(t.brief()).toContain("earlier branch no longer exists");
    expect(t.files()).not.toContain("src/first.ts");
    expect(t.files()).toContain("src/second.ts");
  });

  it("rejects a card that is not blocked, naming its status, and changes nothing", async () => {
    const t = await blockedCard();
    await t.retry();
    const comments = t.backend.comments.length;
    const res = await t.retry({ reason: "again" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("APP-1 is ready, not blocked");
    expect(t.status()).toBe("ready");
    expect(t.backend.comments).toHaveLength(comments);
  });

  it("does the same through the head's action, at once, and an undo cancels it", async () => {
    const t = await blockedCard();
    await t.say({ action: "retry_card", card: "APP-1", reason: "the tool is installed now" });
    expect(t.heart.listPendingActions()).toEqual([]);
    expect(t.status()).toBe("ready");
    expect(t.backend.comments.at(-1)?.body).toContain("the tool is installed now");
    const entry = t.heart.undoLog.list("app").find((e) => e.action === "retry_card");
    expect(entry?.summary).toBe("Retry APP-1 from its existing branch: the tool is installed now");
    await t.heart.undo(entry?.id ?? "");
    expect(t.status()).toBe("cancelled");
  });

  it("runs a retry asked by the head", async () => {
    const t = await blockedCard();
    await t.say({ action: "retry_card", card: "APP-1", reason: "the tool is installed now" });
    await t.rerun();
    expect(t.status()).toBe("done");
    expect(t.files()).toContain("src/first.ts");
  });

  describe("whose branch is on the remote with an open pull request (FIX-63)", () => {
    /** The card has pushed its branch and opened its pull request; the local branch is gone, so only the remote holds the work. */
    const pushedCard = async () => {
      const t = await blockedCard({ origin: true });
      expect(t.backend.prs).toEqual([expect.objectContaining({ branch: BRANCH, merged: false })]);
      git(t.code, "branch", "-D", BRANCH);
      const pushed = git(t.remote, "rev-parse", BRANCH).trim();
      return { ...t, pushed };
    };
    /** The remote branch kept the earlier work, gained the new run's, and the one pull request was merged. */
    const continuedOnRemote = (t: Awaited<ReturnType<typeof pushedCard>>) => {
      expect(t.status()).toBe("done");
      expect(git(t.remote, "merge-base", "--is-ancestor", t.pushed, BRANCH)).toBe("");
      const files = git(t.remote, "ls-tree", "-r", "--name-only", BRANCH);
      expect(files).toContain("src/first.ts");
      expect(files).toContain("src/second.ts");
      expect(t.backend.prs).toEqual([expect.objectContaining({ branch: BRANCH, merged: true })]);
    };
    const backTo = async (t: Awaited<ReturnType<typeof pushedCard>>, status: "in_progress" | "review") => {
      const card = t.backend.cards.get("app/APP-1");
      if (!card) throw new Error("APP-1 is missing");
      await t.backend.setStatus(t.heart.projects.get("app"), card, status);
    };

    it("continues on the remote branch after boros restarts while the card runs", async () => {
      const t = await pushedCard();
      await backTo(t, "in_progress");
      t.db.run(
        "INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', 'APP-1', '[]', '2026-01-01')",
      );
      expect(await t.heart.recover()).toEqual(["app/APP-1"]);
      await t.rerun();
      expect(t.brief()).toContain(`existing branch \`${BRANCH}\``);
      continuedOnRemote(t);
    });

    it("continues on the remote branch when recovery finds the card orphaned in review", async () => {
      const t = await pushedCard();
      await backTo(t, "review");
      expect(await t.heart.recover()).toEqual(["app/APP-1"]);
      await t.rerun();
      continuedOnRemote(t);
    });

    it("continues on the remote branch when retried", async () => {
      const t = await pushedCard();
      await t.retry({ reason: "CI is fixed" });
      expect(t.backend.comments.at(-1)?.body).toContain(`continues on branch \`${BRANCH}\``);
      await t.rerun();
      continuedOnRemote(t);
    });

    it("continues on the remote branch, not the title's, when the card was renamed and restarted", async () => {
      const t = await pushedCard();
      rename(t);
      await backTo(t, "review");
      await t.heart.recover();
      await t.rerun();
      continuedOnRemote(t);
    });

    it("starts over only when restarted from scratch, closing the old pull request with a comment", async () => {
      const t = await pushedCard();
      const closing: string[] = [];
      const close = t.backend.closePullRequests.bind(t.backend);
      // MemoryBackend.closePullRequests drops the comment: record it on the way.
      Object.assign(t.backend, {
        closePullRequests: async (...args: Parameters<CardsBackend["closePullRequests"]>) => {
          closing.push(args[2]);
          return close(args[0], args[1]);
        },
      });
      await t.say({ action: "retry_card", card: "APP-1", reason: "the approach was wrong", from: "scratch" });
      expect(t.status()).toBe("ready");
      expect(closing).toEqual([expect.stringContaining("restarts from scratch on branch")]);
      expect(t.backend.prs[0]).toMatchObject({ branch: BRANCH, closed: true });
      expect(t.backend.comments.at(-1)?.body).toContain("Closed its pull request(s) #1");
      const entry = t.heart.undoLog.list("app").find((e) => e.action === "retry_card");
      expect(entry?.summary).toBe(
        "Restart APP-1 from scratch, closing its pull request: the approach was wrong",
      );

      await t.rerun();
      expect(t.status()).toBe("done");
      expect(t.brief()).toContain("restarted from scratch");
      const fresh = `${BRANCH}-2`;
      expect(t.backend.prs[1]).toMatchObject({ branch: fresh, merged: true });
      const files = git(t.remote, "ls-tree", "-r", "--name-only", fresh);
      expect(files).not.toContain("src/first.ts");
      expect(files).toContain("src/second.ts");
      // The old branch is kept, untouched.
      expect(git(t.remote, "rev-parse", BRANCH).trim()).toBe(t.pushed);
    });
  });

  describe("whose saved pull request is no longer open (FIX-23)", () => {
    const savedNumber = (t: Awaited<ReturnType<typeof blockedCard>>) =>
      (JSON.parse(t.db.kvGet("pr:app/APP-1") ?? "{}") as { number?: number }).number;

    it("merges through the reopened pull request after its cancel is undone (HEART-40)", async () => {
      const t = await blockedCard({ origin: true });
      await t.say({ action: "cancel_card", card: "APP-1", reason: "not needed" });
      expect(t.backend.prs).toEqual([expect.objectContaining({ closed: true, merged: false })]);
      const cancel = t.heart.undoLog.list("app").find((e) => e.action === "cancel_card");
      await t.heart.undo(cancel?.id ?? "");
      await t.rerun();
      expect(t.status()).toBe("done");
      expect(t.backend.prs).toEqual([expect.objectContaining({ closed: false, merged: true })]);
    });

    it("reopens a pull request closed by hand and merges it", async () => {
      const t = await blockedCard({ origin: true });
      await t.backend.closePullRequests(
        t.heart.projects.get("app"),
        Card.parse(t.backend.cards.get("app/APP-1")),
      );
      await t.retry();
      await t.rerun();
      expect(t.status()).toBe("done");
      expect(t.backend.prs).toEqual([expect.objectContaining({ closed: false, merged: true })]);
    });

    it.each([
      { gone: "cannot be reopened", left: { closed: true, reopenRefused: true } },
      { gone: "was already merged", left: { merged: true } },
    ])("opens a new pull request when the saved one $gone, naming both on the issue", async ({ left }) => {
      const t = await blockedCard({ origin: true });
      Object.assign(t.backend.prs[0] ?? {}, left);
      await t.retry();
      await t.rerun();
      expect(t.status()).toBe("done");
      expect(t.backend.prs).toHaveLength(2);
      expect(t.backend.prs[1]).toMatchObject({ branch: BRANCH, merged: true });
      expect(savedNumber(t)).toBe(2);
      expect(t.backend.comments.map((c) => c.body)).toContainEqual(expect.stringMatching(/#1\b[\s\S]*#2\b/));
    });
  });

  const LESSONS = ".claude/rules/lessons.md";
  /**
   * APP-1's branch as an earlier boros left it: with the heart's own lessons commit on it, and the union attribute
   * that boros set in the repository when it made that commit.
   */
  const withHeartLessons = (t: Awaited<ReturnType<typeof blockedCard>>) => {
    const old = join(t.root, "old");
    git(t.root, "clone", "-q", "-b", BRANCH, t.remote, old);
    mkdirSync(join(old, ".claude/rules"), { recursive: true });
    writeFileSync(join(old, LESSONS), "# Lessons learned\n\n- remember Y (APP-1)\n");
    git(old, "add", "-A");
    git(old, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "docs(APP-1): lessons learned");
    git(old, "push", "-q", "origin", BRANCH);
    writeFileSync(join(t.code, ".git/info/attributes"), `${LESSONS} merge=union\n`);
  };
  /** Another card merges on the remote's main, adding its own lesson, while APP-1 is blocked. */
  const otherCardMerges = (t: Awaited<ReturnType<typeof blockedCard>>) => {
    const other = join(t.root, "other");
    git(t.root, "clone", "-q", t.remote, other);
    mkdirSync(join(other, ".claude/rules"), { recursive: true });
    writeFileSync(join(other, LESSONS), "# Lessons learned\n\n- remember Z (APP-2)\n");
    writeFileSync(join(other, "other.ts"), "other\n");
    git(other, "add", "-A");
    git(other, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "feat(APP-2): other card");
    git(other, "push", "-q", "origin", "main");
  };

  it("is not blocked by the heart's lessons commit when the fang merges main into the branch", async () => {
    const t = await blockedCard({
      origin: true,
      later: (wt) => {
        git(wt, "fetch", "-q", "origin");
        git(wt, "-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-edit", "origin/main");
      },
    });
    withHeartLessons(t);
    expect(git(t.remote, "show", `${BRANCH}:${LESSONS}`)).toContain("- remember Y (APP-1)");
    otherCardMerges(t);
    await t.retry();
    await t.rerun();
    expect(t.backend.comments.map((c) => c.body).join("\n")).not.toContain("outside the write scope");
    expect(t.status()).toBe("done");
  });

  it("is not blocked by the heart's lessons commit when the fang rebases the branch on main", async () => {
    const t = await blockedCard({
      origin: true,
      later: (wt) => {
        git(wt, "fetch", "-q", "origin");
        git(wt, "-c", "user.name=t", "-c", "user.email=t@t", "rebase", "-q", "origin/main");
      },
    });
    withHeartLessons(t);
    otherCardMerges(t);
    await t.retry();
    await t.rerun();
    expect(t.backend.comments.map((c) => c.body).join("\n")).not.toContain("outside the write scope");
    expect(t.status()).toBe("done");
  });

  it("still blocks a retried fang that changes the lessons file itself", async () => {
    const t = await blockedCard({
      origin: true,
      later: (wt) => writeFileSync(join(wt, LESSONS), "# Lessons learned\n\n- rewritten by the fang\n"),
    });
    withHeartLessons(t);
    await t.retry();
    await t.rerun();
    expect(t.status()).toBe("blocked");
    expect(t.backend.comments.at(-1)?.body).toContain(`Changed files outside the write scope: ${LESSONS}`);
  });

  it("still blocks a retried fang that removes a lesson the heart added", async () => {
    const t = await blockedCard({
      origin: true,
      later: (wt) =>
        writeFileSync(
          join(wt, LESSONS),
          readFileSync(join(wt, LESSONS), "utf8").replace("- remember Y (APP-1)\n", ""),
        ),
    });
    withHeartLessons(t);
    await t.retry();
    await t.rerun();
    expect(t.status()).toBe("blocked");
    expect(t.backend.comments.at(-1)?.body).toContain(`Changed files outside the write scope: ${LESSONS}`);
  });

  it("still blocks a retried fang that adds its own line to the lessons file", async () => {
    const t = await blockedCard({
      origin: true,
      later: (wt) =>
        writeFileSync(join(wt, LESSONS), `${readFileSync(join(wt, LESSONS), "utf8")}- mine (APP-1)\n`),
    });
    withHeartLessons(t);
    await t.retry();
    await t.rerun();
    expect(t.status()).toBe("blocked");
    expect(t.backend.comments.at(-1)?.body).toContain(`Changed files outside the write scope: ${LESSONS}`);
  });
});

describe("the lessons pull request", () => {
  const LESSONS = ".claude/rules/lessons.md";
  const BRANCH = "docs/LESSONS-1-lessons";
  const many = (n: number) => Array.from({ length: n }, (_, i) => `lesson ${i}`);
  const changes = '```boros-verdict\n{"verdict":"changes","findings":["a line holds a secret"]}\n```';

  /** One card, APP-1, ran and merged, reporting these lessons; the lessons card's review answers `verdict`. */
  async function learned(lessons: string[], { verdict = approve } = {}) {
    let now = new Date("2026-12-08T12:00:00Z");
    const env = setup(
      {
        respond: (opts) => {
          if (opts.level === "planner") return "ok";
          if (opts.level === "investigator")
            return opts.instructions.includes("# LESSONS-") ? verdict : approve;
          mkdirSync(join(opts.cwd, "src"), { recursive: true });
          writeFileSync(join(opts.cwd, "src/a.ts"), "a\n");
          return report("done", { lessons });
        },
      },
      undefined,
      { now: () => now },
    );
    const card = Card.parse({
      ...newCard("APP-1"),
      project: "app",
      status: "ready",
      createdAt: now.toISOString(),
    });
    await env.backend.createCard(env.heart.projects.get("app"), card);
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
    // A lessons card starts only where the economy allows a card: `eat` makes the project eat and ticks.
    const eat = async () => {
      await env.heart.command("app", "eat");
      await env.heart.idle();
    };
    const later = (hours: number) => {
      now = new Date(now.getTime() + hours * 3_600_000);
    };
    const status = () => env.backend.cards.get("app/LESSONS-1")?.status;
    const lessonCards = () => [...env.backend.cards.values()].filter((c) => c.id.startsWith("LESSONS-"));
    return { ...env, eat, later, status, lessonCards };
  }

  it("is not made while the project is not eating", async () => {
    const t = await learned(many(10));
    await t.heart.tick();
    await t.heart.idle();
    expect(t.lessonCards()).toHaveLength(0);
  });

  it("is not made while the user has paused the project", async () => {
    const t = await learned(many(10));
    await t.heart.command("app", "bask");
    await t.heart.tick();
    await t.heart.idle();
    expect(t.lessonCards()).toHaveLength(0);
  });

  it("is made as soon as 10 lessons wait, reviewed and merged", async () => {
    const t = await learned(many(10));
    await t.eat();
    expect(t.status()).toBe("done");
    expect(t.backend.prs.at(-1)).toMatchObject({ card: "LESSONS-1", branch: BRANCH, merged: true });
    expect(git(t.code, "diff", "--name-only", `main...${BRANCH}`).trim()).toBe(LESSONS);
    const file = git(t.code, "show", `${BRANCH}:${LESSONS}`);
    expect(file).toContain("- lesson 0 (APP-1)");
    expect(file).toContain("- lesson 9 (APP-1)");
    expect(t.fake.sessions.some((o) => o.instructions.includes("# LESSONS-1"))).toBe(true);
    // Merged lessons are not proposed again.
    t.later(48);
    await t.eat();
    expect(t.lessonCards()).toHaveLength(1);
  });

  it("waits a day when fewer than 10 lessons wait", async () => {
    const t = await learned(["remember Y"]);
    t.later(23);
    await t.eat();
    expect(t.lessonCards()).toHaveLength(0);
    t.later(1);
    await t.eat();
    expect(t.status()).toBe("done");
    expect(git(t.code, "show", `${BRANCH}:${LESSONS}`)).toContain("- remember Y (APP-1)");
  });

  it("is not made for lessons the file already holds", async () => {
    const t = await learned(["remember Y"]);
    mkdirSync(join(t.code, ".claude/rules"), { recursive: true });
    writeFileSync(join(t.code, LESSONS), "# Lessons learned\n\n- Remember Y. (APP-9)\n");
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "lessons");
    t.later(24);
    await t.eat();
    expect(t.lessonCards()).toHaveLength(0);
  });

  it("is closed when the review refuses it, and tried again a day later", async () => {
    const t = await learned(many(10), { verdict: changes });
    await t.eat();
    expect(t.status()).toBe("cancelled");
    expect(t.backend.prs.at(-1)).toMatchObject({ card: "LESSONS-1", closed: true, merged: false });
    expect(t.backend.comments.some((c) => c.body.includes("a line holds a secret"))).toBe(true);
    await t.eat();
    expect(t.lessonCards()).toHaveLength(1);
    t.later(24);
    await t.eat();
    expect(t.lessonCards()).toHaveLength(2);
  });

  it("merges only after the user's approval where its risk needs one", async () => {
    // The setting changes after APP-1 merged without it.
    const t = await learned(["remember Y"]);
    t.settings.update({ quality: { approvalRisks: ["low", "high"] } });
    t.later(24);
    await t.heart.command("app", "eat");
    await until(() => t.heart.runner.pendingApprovals().includes("app/LESSONS-1"));
    expect(t.status()).toBe("awaiting_approval");
    expect(t.backend.prs.at(-1)?.merged).toBe(false);
    t.heart.runner.approve("app", "LESSONS-1");
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.backend.prs.at(-1)?.merged).toBe(true);
  });

  it("is cancelled by a restart that found it unfinished, keeping its lessons", async () => {
    // The setting changes after APP-1 merged without it.
    const t = await learned(["remember Y"]);
    t.settings.update({ quality: { approvalRisks: ["low", "high"] } });
    t.later(24);
    await t.heart.command("app", "eat");
    await until(() => t.heart.runner.pendingApprovals().includes("app/LESSONS-1"));
    await t.heart.recover();
    await t.heart.idle();
    expect(t.status()).toBe("cancelled");
    expect(t.backend.prs.at(-1)).toMatchObject({ card: "LESSONS-1", closed: true, merged: false });
    expect(t.db.all("SELECT key FROM lessons")).toHaveLength(1);
  });
});

describe("rescue sessions (ADR 0014)", () => {
  function rescueSetup(chewSays: string[] = [approve]) {
    const told: string[] = [];
    let reviews = 0;
    const env = setup({
      respond: (opts, text) => {
        if (opts.level === "investigator")
          return chewSays[Math.min(reviews++, chewSays.length - 1)] ?? approve;
        if (opts.level === "executor") told.push(text);
        return "Found it: the sandbox blocked pnpm. Fixed and checked.";
      },
      writes: { "src/fix.ts": "export const fixed = true;\n" },
    });
    const idleAgent = () =>
      until(() => {
        const r = env.heart.rescue.get("app");
        return !!r && env.heart.sessions.get(r.sessionId)?.state === "waiting_user";
      });
    return { ...env, told, idleAgent, reviews: () => reviews };
  }

  it("talks to the user, ships through review and CI, and records a high-risk card", async () => {
    const t = rescueSetup();
    const r = await t.heart.startRescue("app", "pnpm fails in every card");
    expect(r.card).toMatchObject({ id: "RESCUE-1", risk: "high", type: "fix" });
    await t.idleAgent();
    expect(t.told[0]).toBe("pnpm fails in every card");
    const opts = t.fake.sessions.find((o) => o.cwd === r.worktree);
    expect(opts).toMatchObject({ level: "executor", allowWebSearch: true });
    // The whole repository is leased: no card of it starts meanwhile.
    expect(t.heart.leases()).toEqual([{ project: "app", card: "RESCUE-1", scopes: ["web:**"] }]);

    await t.heart.chat(r.sessionId, "also add a test");
    expect(t.told[1]).toBe("also add a test");

    expect(await t.heart.shipRescue("app")).toBe("merged");
    expect(t.backend.prs).toEqual([expect.objectContaining({ branch: "fix/RESCUE-1-rescue", merged: true })]);
    expect(t.backend.cards.get("app/RESCUE-1")?.status).toBe("done");
    expect(t.heart.rescue.get("app")).toBeNull();
    expect(t.heart.leases()).toEqual([]);
    expect(t.heart.sessions.get(r.sessionId)?.state).toBe("ended");
  });

  it("sends review findings back to the agent and ships again", async () => {
    const t = rescueSetup([
      '```boros-verdict\n{"verdict":"changes","findings":["add a test"]}\n```',
      approve,
    ]);
    const r = await t.heart.startRescue("app", "fix it");
    await t.idleAgent();
    expect(await t.heart.shipRescue("app")).toBe("changes_requested");
    await t.idleAgent();
    expect(t.told.at(-1)).toContain("1. add a test");
    expect(t.backend.cards.get("app/RESCUE-1")?.status).toBe("in_progress");
    expect(await t.heart.shipRescue("app")).toBe("merged");
    expect(t.backend.prs).toHaveLength(1);
    expect(t.heart.sessions.get(r.sessionId)?.state).toBe("ended");
  });

  it("sends review findings written as objects back to the agent", async () => {
    const t = rescueSetup([
      '```boros-verdict\n{"verdict":"changes","findings":[{"id":1,"file":"src/fix.ts","line":3,"rule":"AGENTS.md","summary":"cancelled cards vanish"}]}\n```',
    ]);
    await t.heart.startRescue("app", "fix it");
    await t.idleAgent();
    expect(await t.heart.shipRescue("app")).toBe("changes_requested");
    await t.idleAgent();
    expect(t.told.at(-1)).toContain("1. src/fix.ts:3: cancelled cards vanish (AGENTS.md)");
  });

  it("sends the review's own text to the agent when its verdict cannot be read", async () => {
    const unreadable =
      'Cancelled cards vanish from the board.\n```boros-verdict\n{"verdict":"maybe","findings":[]}\n```';
    // The heart asks once more for the verdict, which is still unreadable.
    const t = rescueSetup([unreadable, unreadable, approve]);
    await t.heart.startRescue("app", "fix it");
    await t.idleAgent();
    expect(await t.heart.shipRescue("app")).toBe("changes_requested");
    await t.idleAgent();
    expect(t.told.at(-1)).toContain("Cancelled cards vanish from the board.");
  });

  it("logs a rescue that fails to start", async () => {
    const t = rescueSetup();
    t.backend.createCard = async () => {
      throw new Error("GitHub is down");
    };
    await expect(t.heart.startRescue("app", "fix it")).rejects.toThrow("GitHub is down");
    expect(t.logged).toContainEqual(expect.stringMatching(/^warn .*rescue.*app.*GitHub is down/));
  });

  it("refuses to ship while the agent works, or with nothing changed", async () => {
    const t = setup({ respond: () => "nothing to do" });
    await t.heart.startRescue("app", "look around");
    await until(
      () => t.heart.sessions.get(t.heart.rescue.get("app")?.sessionId ?? "")?.state === "waiting_user",
    );
    await expect(t.heart.shipRescue("app")).rejects.toThrow("nothing to ship");
    await t.heart.abortRescue("app");
    expect(t.backend.cards.get("app/RESCUE-1")?.status).toBe("cancelled");
    expect(t.heart.leases()).toEqual([]);
  });

  it("is never run by the scheduler, and a restart closes it keeping its work", async () => {
    const t = rescueSetup();
    const r = await t.heart.startRescue("app", "fix it");
    await t.idleAgent();
    expect(await t.heart.command("app", "bite")).toContain("No card is ready");
    await t.heart.recover();
    expect(t.backend.cards.get("app/RESCUE-1")?.status).toBe("cancelled");
    expect(git(t.code, "ls-tree", "-r", "--name-only", r.branch)).toContain("src/fix.ts");
  });

  it("needs Face ID to start and to ship", async () => {
    const t = rescueSetup();
    const { app } = createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(t.root, "no-ui"),
      settingsRepo: t.paths.settingsRepo,
    });
    const post = (path: string, body?: unknown) =>
      app.request(path, {
        method: "POST",
        body: body ? JSON.stringify(body) : undefined,
        headers: { "content-type": "application/json" },
      });
    expect((await post("/api/projects/app/rescue", { goal: "x" })).status).toBe(403);
    expect(t.heart.rescue.get("app")).toBeNull();
    await t.heart.startRescue("app", "x");
    expect((await post("/api/projects/app/rescue/ship")).status).toBe(403);
    expect((await post("/api/projects/app/rescue/abort")).status).toBe(200);
  });

  it("never takes messages for a reviewer", async () => {
    const t = setup({ respond: () => "ack" });
    const chew = t.heart.sessions.start({
      project: "app",
      kind: "chew",
      role: "chew",
      risk: "low",
      title: "Review",
      cardId: "APP-1",
      cwd: t.code,
      level: "investigator",
      instructions: "",
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
    });
    await expect(t.heart.chat(chew.id, "create cards please")).rejects.toThrow(
      "The reviewer works on its own",
    );
  });
});

describe("adopting prey items without agents (ADR 0016)", () => {
  function adoptSetup(verdicts: string[] = [approve]) {
    let headAction: unknown = null;
    let reviews = 0;
    const env = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return headAction ? `\`\`\`boros-action\n${JSON.stringify(headAction)}\n\`\`\`` : "ok";
        if (opts.level === "investigator")
          return verdicts[Math.min(reviews++, verdicts.length - 1)] ?? approve;
        throw new Error("no fang may run for an adoption");
      },
    });
    const head = env.heart.head("app");
    const adopt = async (items: string[]) => {
      headAction = { action: "adopt_items", items };
      await env.heart.chat(head.id, "adopt them");
      headAction = null;
      const pending = env.heart.listPendingActions().at(-1);
      if (!pending) throw new Error("no pending action");
      expect(pending.confirm).toBe("tap");
      await env.heart.approveAction(pending.id);
      await env.heart.idle();
    };
    const notes = () => env.heart.sessions.messages(head.id).map((m) => m.text);
    return { ...env, head, adopt, notes, reviews: () => reviews };
  }
  const branch = "chore/ADOPT-1-prey";

  it("copies every item in one pull request, with one review and no fang", async () => {
    const t = adoptSetup();
    await t.adopt(["testing@1.0.0", "systematic-debugging@1.0.0"]);
    expect(t.backend.prs).toEqual([expect.objectContaining({ branch, merged: true })]);
    const files = git(t.code, "ls-tree", "-r", "--name-only", branch).split("\n");
    expect(files).toContain(".claude/rules/testing.md");
    expect(files).toContain(".claude/skills/systematic-debugging/SKILL.md");
    expect(t.backend.cards.get("app/ADOPT-1")?.status).toBe("done");
    expect(t.fake.sessions.filter((o) => o.level === "executor")).toHaveLength(0);
    expect(t.reviews()).toBe(1);
    expect(t.heart.leases()).toEqual([]);
    expect(
      t.notes().some((n) => n.includes("ADOPT-1: testing@1.0.0, systematic-debugging@1.0.0 — merged")),
    ).toBe(true);
  });

  it("leaves out an item whose file the project changed", async () => {
    const t = adoptSetup();
    mkdirSync(join(t.code, ".claude/rules"), { recursive: true });
    writeFileSync(join(t.code, ".claude/rules/testing.md"), "# our own testing rules\n");
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "our rules");
    await t.adopt(["testing@1.0.0", "conventional-commits@1.0.0"]);
    expect(git(t.code, "show", `${branch}:.claude/rules/testing.md`)).toBe("# our own testing rules\n");
    expect(git(t.code, "ls-tree", "-r", "--name-only", branch)).toContain(
      ".claude/rules/conventional-commits.md",
    );
    expect(
      t
        .notes()
        .some((n) => n.includes("Left out: testing@1.0.0: the project changed .claude/rules/testing.md")),
    ).toBe(true);
  });

  it("creates nothing for an unknown item or an old version", async () => {
    const t = adoptSetup();
    await expect(t.adopt(["nope@1.0.0"])).rejects.toThrow('the prey has no item "nope"');
    await expect(t.adopt(["testing@0.9.0"])).rejects.toThrow("testing is at 1.0.0 in the prey");
    expect([...t.backend.cards.keys()].some((k) => k.includes("ADOPT"))).toBe(false);
  });

  it("does not merge when CI keeps being cancelled", async () => {
    const t = adoptSetup();
    t.backend.checkStates = ["cancelled", "cancelled", "cancelled"];
    await t.adopt(["testing@1.0.0"]);
    expect(t.backend.prs[0]?.merged).toBe(false);
    expect(t.backend.cards.get("app/ADOPT-1")?.status).toBe("blocked");
  });

  it("does not merge when the review asks for changes", async () => {
    const t = adoptSetup([
      '```boros-verdict\n{"verdict":"changes","findings":["contradicts AGENTS.md"]}\n```',
    ]);
    await t.adopt(["testing@1.0.0"]);
    expect(t.backend.prs[0]?.merged).toBe(false);
    expect(t.backend.cards.get("app/ADOPT-1")?.status).toBe("blocked");
    expect(t.backend.comments.at(-1)?.body).toContain("contradicts AGENTS.md");
  });
});

describe("card ids", () => {
  it("are never reused, not even those of cancelled cards", async () => {
    const plan = (id: string) =>
      `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard(id)] })}\n\`\`\``;
    const next = "APP-1";
    const t = setup({ respond: (opts) => (opts.level === "planner" ? plan(next) : "ok") });
    const said: string[] = [];
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "chat.message") said.push(m.message.text);
    });
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "plan");
    const first = t.backend.cards.get("app/APP-1") as Card;
    await t.backend.setStatus(t.heart.projects.get("app"), first, "cancelled");

    await t.heart.chat(head.id, "plan again");
    expect(said.some((m) => m.startsWith("Created 1 card(s): APP-2 (you sent APP-1, #2)"))).toBe(true);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("cancelled");
    expect(t.backend.cards.get("app/APP-2")?.status).toBe("ready");
  });

  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;

  /** A head that answers its first message with `answer`. */
  async function headSays(answer: string, before?: (t: ReturnType<typeof setup>) => void) {
    const heard: string[] = [];
    const t = setup({
      respond: (opts, text) => {
        if (opts.level !== "planner") return "ok";
        heard.push(text);
        return heard.length === 1 ? answer : "ok";
      },
    });
    before?.(t);
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "plan");
    const nextTurn = async () => {
      await t.heart.chat(head.id, "and then?");
      return heard.at(-1) ?? "";
    };
    return { ...t, head, nextTurn };
  }

  const existing = (id: string) =>
    Card.parse({ ...newCard(id), project: "app", status: "ready", createdAt: "2026-01-01T00:00:00Z" });

  it("resolves placeholders between the cards of one action and tells the head the final ids", async () => {
    const t = await headSays(
      block({
        action: "create_cards",
        cards: [
          newCard("APP-?1"),
          newCard("APP-?2", { dependsOn: ["APP-?1"], acceptance: ["Works once APP-?1 is merged"] }),
        ],
      }),
      (env) => env.backend.cards.set("app/APP-4", existing("APP-4")),
    );
    const second = t.backend.cards.get("app/APP-6");
    expect(second?.dependsOn).toEqual(["APP-5"]);
    expect(second?.acceptance).toEqual(["Works once APP-5 is merged"]);
    expect(await t.nextTurn()).toMatch(
      /Created 2 card\(s\): APP-5 \(you sent APP-\?1.*APP-6 \(you sent APP-\?2/,
    );
  });

  it("resolves a placeholder in a later action of the same message", async () => {
    const t = await headSays(
      [
        block({ action: "create_cards", cards: [newCard("APP-?1")] }),
        block({
          action: "update_card",
          card: "APP-4",
          reason: "needs it",
          changes: { dependsOn: ["APP-?1"] },
        }),
      ].join("\n"),
      (env) => env.backend.cards.set("app/APP-4", existing("APP-4")),
    );
    expect(t.backend.cards.get("app/APP-4")?.dependsOn).toEqual(["APP-5"]);
    expect(chatSays(t.heart, t.head.id, "Not cards of this project")).toBe(false);
  });

  it("refuses a placeholder that no card of the message has, and keeps no id for the refused batch", async () => {
    const t = await headSays(
      block({ action: "create_cards", cards: [newCard("APP-?1", { dependsOn: ["APP-?9"] })] }),
    );
    expect(chatSays(t.heart, t.head.id, "APP-1 depends on APP-?9 (no such card)")).toBe(true);
    expect(t.backend.cards.size).toBe(0);
  });
});

describe("problems a fang finds outside its scope", () => {
  const finding = (path: string, title = "Unused import") => ({
    title,
    path,
    detail: `biome: unused import in ${path}`,
  });

  function findingsSetup(findings: unknown[]) {
    const t = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        return report("done", { lessons: [], findings });
      },
      writes: { "src/a.ts": "a\n" },
    });
    return t;
  }

  it("become ready FIX cards scoped to the file, linked to the card that found them", async () => {
    const t = findingsSetup([
      finding("lib/shell.ts"),
      finding("src/inside.ts"), // inside the card's own scope: the fang fixes it
      finding("../etc/passwd"), // not a plain path
      { title: "no path" }, // invalid: ignored, the report still counts
    ]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.backend.cards.get("app/FIX-1")).toMatchObject({
      title: "Unused import",
      type: "fix",
      status: "ready",
      writeScope: ["lib/shell.ts"],
      acceptance: [
        "biome: unused import in lib/shell.ts",
        "Only lib/shell.ts changes.",
        "The project's checks pass.",
      ],
    });
    expect([...t.backend.cards.keys()].filter((k) => k.includes("FIX"))).toEqual(["app/FIX-1"]);
    expect(
      t.backend.comments.some(
        (c) => c.card === "APP-1" && c.body.includes("FIX-1 Unused import (lib/shell.ts)"),
      ),
    ).toBe(true);
    expect(t.backend.comments.some((c) => c.card === "FIX-1" && c.body.includes("Found by APP-1"))).toBe(
      true,
    );
  });

  it("are not created again for the same problem in another file; the open card hears of it", async () => {
    const t = findingsSetup([
      finding("apps/heart/src/heart.test.ts", "Real-git heart tests time out under load"),
      finding("apps/heart/package.json", "Heart tests time out on a loaded machine"),
    ]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect([...t.backend.cards.keys()].filter((k) => k.includes("FIX"))).toEqual(["app/FIX-1"]);
    expect(
      t.backend.comments.some(
        (c) =>
          c.card === "FIX-1" &&
          c.body.includes("Also found by APP-1") &&
          c.body.includes("apps/heart/package.json"),
      ),
    ).toBe(true);
  });

  it("wait for the card that found them: they may need its changes", async () => {
    const t = findingsSetup([finding("lib/shell.ts")]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/FIX-1")?.dependsOn).toEqual(["APP-1"]);
  });

  it("are not created twice while the first card is still open", async () => {
    const t = findingsSetup([finding("lib/shell.ts"), finding("lib/shell.ts")]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect([...t.backend.cards.keys()].filter((k) => k.includes("FIX"))).toEqual(["app/FIX-1"]);
  });
});

describe("findings the fang judges against the open cards", () => {
  const FOUND = {
    title: "Real-git heart tests time out under load",
    path: "lib/slow.test.ts",
    detail: "vitest: 5 s timeout hit in 3 tests while load average was 80",
  };
  /** APP-1 runs and finds FOUND; APP-2 is open, worded so that no two of its words match FOUND's title. */
  function judgeSetup(answer: string) {
    const asked: string[] = [];
    const t = setup({
      respond: (opts, text) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({
            action: "create_cards",
            cards: [
              newCard("APP-1"),
              newCard("APP-2", { title: "Suite flakes when the CPU is busy", writeScope: ["lib/other/**"] }),
            ],
          })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        if (text.includes("boros-duplicates")) {
          asked.push(text);
          return answer;
        }
        return report("done", { lessons: [], findings: [FOUND] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    return { ...t, asked };
  }
  const fixCards = (t: ReturnType<typeof judgeSetup>) =>
    [...t.backend.cards.keys()].filter((k) => k.includes("FIX"));

  it("files a finding the fang judges the same problem as an open card as a comment on it", async () => {
    const t = judgeSetup('```boros-duplicates\n{"findings": [{"finding": 1, "duplicateOf": "APP-2"}]}\n```');
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(t.asked[0]).toContain("APP-2 Suite flakes when the CPU is busy");
    expect(t.asked[0]).toContain("1. Real-git heart tests time out under load (lib/slow.test.ts)");
    expect(fixCards(t)).toEqual([]);
    expect(
      t.backend.comments.some(
        (c) =>
          c.card === "APP-2" && c.body.includes("Also found by APP-1") && c.body.includes("lib/slow.test.ts"),
      ),
    ).toBe(true);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });

  it("opens a card for a finding the fang judges new", async () => {
    const t = judgeSetup('```boros-duplicates\n{"findings": [{"finding": 1, "duplicateOf": null}]}\n```');
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(fixCards(t)).toEqual(["app/FIX-1"]);
  });

  it("ignores a duplicate that names no open card", async () => {
    const t = judgeSetup('```boros-duplicates\n{"findings": [{"finding": 1, "duplicateOf": "APP-9"}]}\n```');
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(fixCards(t)).toEqual(["app/FIX-1"]);
  });

  it("falls back to comparing titles when the fang gives no valid answer", async () => {
    const t = judgeSetup("I am not sure.");
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(fixCards(t)).toEqual(["app/FIX-1"]);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });
});

describe("review findings need evidence (ADR 0048)", () => {
  const verdict = (findings: unknown[]) =>
    `\`\`\`boros-verdict\n${JSON.stringify({ verdict: "changes", findings })}\n\`\`\``;
  const verification = (answers: Array<[number, boolean]>) =>
    `\`\`\`boros-verification\n${JSON.stringify({ findings: answers.map(([finding, confirmed]) => ({ finding, confirmed, why: confirmed ? "seen" : "not in the code" })) })}\n\`\`\``;
  const evidenced = (summary: string) => ({
    severity: "blocking",
    file: "src/a.ts",
    line: 1,
    summary,
    evidence: "1: a",
  });

  /**
   * APP-1 (and APP-2, open) planned; APP-1's first review answers `first`, later ones approve. The verifier answers
   * `verifier` (default: a text it cannot read); the fang answers duplicate checks with `duplicates`.
   */
  function reviewSetup(
    first: string,
    { verifier = "I looked.", duplicates = "No answer.", risk = "low" as Card["risk"] } = {},
  ) {
    let reviews = 0;
    const fixes: string[] = [];
    const verifiers: string[] = [];
    const t = setup({
      respond: (opts, text) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({
            action: "create_cards",
            cards: [
              newCard("APP-1", { risk }),
              newCard("APP-2", { title: "Rework the shell", writeScope: ["lib/other/**"] }),
            ],
          })}\n\`\`\``;
        if (opts.level === "investigator") {
          if (opts.instructions.includes("You are the boros review verifier")) {
            verifiers.push(opts.instructions);
            return verifier;
          }
          return reviews++ === 0 ? first : approve;
        }
        if (text.includes("boros-duplicates")) return duplicates;
        if (text.includes("The review requested changes")) fixes.push(text);
        return report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    const run = async () => {
      await createCards(t.heart, []);
      await t.heart.command("app", "bite", "APP-1");
      await t.heart.idle();
    };
    const status = () => t.backend.cards.get("app/APP-1")?.status;
    return { ...t, run, fixes, verifiers, status, reviews: () => reviews };
  }

  it("merges without a new round when blocking findings cite neither evidence nor a rule", async () => {
    const t = reviewSetup(verdict([{ severity: "blocking", file: "src/a.ts", summary: "feels wrong" }]));
    await t.run();
    expect(t.fixes).toEqual([]);
    expect(t.verifiers).toEqual([]);
    expect(t.status()).toBe("done");
    expect(t.backend.prs[0]?.merged).toBe(true);
    expect(t.backend.prComments).toEqual([
      expect.objectContaining({
        card: "APP-1",
        pr: 1,
        body: expect.stringContaining("src/a.ts: feels wrong"),
      }),
    ]);
  });

  it("waits for the user's approval instead of a new round on a high-risk card", async () => {
    const t = reviewSetup(verdict([{ severity: "blocking", summary: "feels wrong" }]), { risk: "high" });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.status() === "awaiting_approval");
    expect(t.status()).toBe("awaiting_approval");
    expect(t.fixes).toEqual([]);
  });

  it("sends the fang exactly the findings the verifier confirms, then reviews again", async () => {
    const t = reviewSetup(verdict([evidenced("drops cancelled cards"), evidenced("loses the order")]), {
      verifier: verification([
        [1, true],
        [2, false],
      ]),
    });
    await t.run();
    expect(t.verifiers[0]).toContain("1. src/a.ts:1: drops cancelled cards\n   Evidence: 1: a");
    expect(t.fixes).toHaveLength(1);
    expect(t.fixes[0]).toContain("1. src/a.ts:1: drops cancelled cards");
    expect(t.fixes[0]).not.toContain("loses the order");
    expect(t.reviews()).toBe(2);
    expect(t.status()).toBe("done");
    expect(t.backend.prComments[0]?.body).toContain("src/a.ts:1: loses the order — not in the code");
  });

  it("does not send a finding the verifier does not confirm", async () => {
    const t = reviewSetup(verdict([evidenced("drops cancelled cards")]), {
      verifier: verification([[1, false]]),
    });
    await t.run();
    expect(t.fixes).toEqual([]);
    expect(t.status()).toBe("done");
  });

  it("sends the evidenced findings when the verifier's answer cannot be read", async () => {
    const t = reviewSetup(
      verdict([
        evidenced("drops cancelled cards"),
        { severity: "blocking", summary: "a hunch", rule: "AGENTS.md" },
      ]),
    );
    await t.run();
    expect(t.verifiers).toHaveLength(1);
    expect(t.fixes[0]).toContain("1. src/a.ts:1: drops cancelled cards");
    expect(t.fixes[0]).toContain("2. a hunch (AGENTS.md)");
    expect(t.status()).toBe("done");
  });

  it("posts nits as one pull request comment and never starts a round", async () => {
    const t = reviewSetup(
      verdict([
        { severity: "nit", file: "src/a.ts", line: 1, summary: "rename a" },
        { severity: "nit", summary: "shorter comment" },
      ]),
    );
    await t.run();
    expect(t.fixes).toEqual([]);
    expect(t.status()).toBe("done");
    expect(t.backend.prComments).toHaveLength(1);
    expect(t.backend.prComments[0]?.body).toContain("- src/a.ts:1: rename a\n- shorter comment");
  });

  it("reads legacy string findings as nits", async () => {
    const t = reviewSetup(verdict(["add a test"]));
    await t.run();
    expect(t.fixes).toEqual([]);
    expect(t.status()).toBe("done");
    expect(t.backend.prComments[0]?.body).toContain("- add a test");
  });

  it("files pre-existing findings as follow-up cards and never starts a round", async () => {
    const t = reviewSetup(
      verdict([
        {
          severity: "pre_existing",
          file: "lib/shell.ts",
          summary: "the shell leaks a handle",
          evidence: "3: open()",
        },
      ]),
    );
    await t.run();
    expect(t.fixes).toEqual([]);
    expect(t.status()).toBe("done");
    expect(t.backend.cards.get("app/FIX-1")).toMatchObject({
      title: "the shell leaks a handle",
      writeScope: ["lib/shell.ts"],
    });
  });

  it("deduplicates pre-existing findings against the open cards", async () => {
    const t = reviewSetup(
      verdict([{ severity: "pre_existing", file: "lib/shell.ts", summary: "the shell leaks a handle" }]),
      {
        duplicates: '```boros-duplicates\n{"findings": [{"finding": 1, "duplicateOf": "APP-2"}]}\n```',
      },
    );
    await t.run();
    expect([...t.backend.cards.keys()].filter((k) => k.includes("FIX"))).toEqual([]);
    expect(t.backend.comments.some((c) => c.card === "APP-2" && c.body.includes("lib/shell.ts"))).toBe(true);
  });
});

describe("cancelling a card", () => {
  it("closes its open pull request and keeps the branch", async () => {
    const t = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1", { risk: "high" })] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        return report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    // High risk: the pull request is open and waits for the user's approval.
    await until(() => t.backend.cards.get("app/APP-1")?.status === "awaiting_approval");
    expect(t.backend.prs).toEqual([expect.objectContaining({ merged: false })]);

    expect(t.heart.runner.cancel("app", "APP-1", "not needed anymore")).toBe(true);
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("cancelled");
    expect(t.backend.prs[0]).toMatchObject({ merged: false, closed: true });
    expect(
      t.backend.comments.some((c) => c.card === "APP-1" && c.body.includes("Closed its pull request(s): #1")),
    ).toBe(true);
    expect(git(t.code, "branch", "--list", t.backend.prs[0]?.branch ?? "")).toContain("APP-1");
  });
});

describe("card branches", () => {
  it("are told apart by the exact card id", async () => {
    const { isCardBranch } = await import("./core/backend");
    expect(isCardBranch("feat/APP-1-voice-input", { id: "APP-1" })).toBe(true);
    expect(isCardBranch("fix/RESCUE-1-rescue", { id: "RESCUE-1" })).toBe(true);
    expect(isCardBranch("chore/ADOPT-2-catalog", { id: "ADOPT-2" })).toBe(true);
    expect(isCardBranch("feat/APP-10-other", { id: "APP-1" })).toBe(false);
    expect(isCardBranch("feat/XAPP-1-other", { id: "APP-1" })).toBe(false);
    // A card is its issue (ADR 0035): new branches carry the number, older ones the old id.
    expect(isCardBranch("feat/12-voice-input", { id: "web#12" })).toBe(true);
    expect(isCardBranch("feat/APP-1-voice-input", { id: "web#12", alias: "APP-1" })).toBe(true);
    expect(isCardBranch("feat/120-other", { id: "web#12" })).toBe(false);
  });
});

describe("a runtime quota exhausted while a card's question is researched", () => {
  const later = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
  const answer = `\`\`\`boros-decision\n${JSON.stringify({
    question: "Which database?",
    options: ["sqlite", "postgres"],
    choice: "postgres",
    rationale: "it scales",
    sources: [],
    confidence: "medium",
    reversalCost: "low",
    door: "two-way",
  })}\n\`\`\``;

  /** One card whose fang asks for research, which the runtime refuses `refusals` times. */
  function researchSetup(refusals: number) {
    let left = refusals;
    let asked = false;
    const head = {
      says: `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``,
    };
    const t = setup({
      respond: (opts) => {
        if (opts.level === "planner") return head.says;
        if (opts.allowWebSearch) return answer;
        if (opts.level === "investigator") return approve;
        if (asked) return report("done", { lessons: [] });
        asked = true;
        return report("research_request", { lessons: [], question: "Which database?" });
      },
      quota: (opts) =>
        opts.allowWebSearch && opts.level !== "planner" && left-- > 0 ? { resetsAt: later(3.5) } : undefined,
      writes: { "src/a.ts": "a\n" },
    });
    const start = async () => {
      await createCards(t.heart, []);
      await t.heart.command("app", "bite");
    };
    const pauses = () => t.heart.notifier.list().filter((n) => n.title.includes("APP-1 paused"));
    const researched = () => t.heart.decisions.list("app", "APP-1").filter((d) => d.origin === "research");
    return { ...t, head, start, pauses, researched, paused: () => until(() => pauses().length > 0) };
  }

  function expectResearched(t: ReturnType<typeof researchSetup>) {
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.researched()).toEqual([expect.objectContaining({ choice: "postgres" })]);
  }

  it("tries again every quotaRetryMinutes and tells the user of the pause once", async () => {
    const t = researchSetup(2);
    t.settings.update({ feast: { quotaRetryMinutes: 0.001 } });
    await t.start();
    await t.heart.idle();
    expectResearched(t);
    expect(t.pauses()).toHaveLength(1);
    const fang = t.heart.sessions.list("app").find((s) => s.kind === "fang")?.id ?? "";
    expect(chatSays(t.heart, fang, "Paused: the runtime's session quota is used up.")).toBe(true);
    expect(chatSays(t.heart, fang, "Resumed: the runtime accepts work again.")).toBe(true);
  });

  it("continues on boros resume", async () => {
    const t = researchSetup(1);
    await t.start();
    await t.paused();
    expect(await t.heart.resumeQuota("app")).toContain("Resumed APP-1");
    await t.heart.idle();
    expectResearched(t);
  });

  it("continues when a reading shows the window reset early", async () => {
    const t = researchSetup(1);
    await t.start();
    await t.paused();
    t.heart.usage.onRateLimit("fake", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: null,
      resetsAt: later(5),
      rejected: false,
      source: "test",
    });
    await t.heart.idle();
    expectResearched(t);
  });

  it("stops waiting when its card is cancelled, and records no decision", async () => {
    const t = researchSetup(1);
    await t.start();
    await t.paused();
    t.head.says = `\`\`\`boros-action\n${JSON.stringify({ action: "cancel_card", card: "APP-1", reason: "not now" })}\n\`\`\``;
    await t.heart.chat(t.heart.head("app").id, "cancel it");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("cancelled");
    expect(t.researched()).toEqual([]);
  });
});

describe("a runtime quota exhausted while a card runs", () => {
  function quotaSetup(refusals: number, resetsAt: () => string | null) {
    let left = refusals;
    const heard: string[] = [];
    const t = setup({
      respond: (opts, text) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        heard.push(text);
        return report("done", { lessons: [] });
      },
      quota: (opts) => (opts.level === "executor" && left-- > 0 ? { resetsAt: resetsAt() } : undefined),
      writes: { "src/a.ts": "a\n" },
    });
    return { ...t, heard };
  }

  it("pauses the card until the quota resets and resends the same message, never blocking it", async () => {
    // More refusals than quality.cardFailureLimit (2): a quota is not a failure of the agent.
    const t = quotaSetup(3, () => new Date(Date.now() - 1_000).toISOString());
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.heard).toEqual(["Implement this card now. Finish with the boros-report block."]);
    expect(t.heart.sessions.list("app").filter((s) => s.kind === "fang")).toHaveLength(1);
    expect(t.heart.notifier.list().some((n) => n.title.includes("APP-1 paused"))).toBe(true);
  });

  it("can be cancelled while it waits for the quota", async () => {
    const t = quotaSetup(1, () => new Date(Date.now() + 3_600_000).toISOString());
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.heart.notifier.list().some((n) => n.title.includes("APP-1 paused")));
    expect(t.heart.runner.cancel("app", "APP-1", "not now")).toBe(true);
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("cancelled");
    expect(t.heard).toEqual([]);
  });

  const paused = (t: ReturnType<typeof quotaSetup>) =>
    until(() => t.heart.notifier.list().some((n) => n.title.includes("APP-1 paused")));
  const later = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

  it("tries again every quotaRetryMinutes, long before the stored reset, and notifies the pause once", async () => {
    const t = quotaSetup(2, () => later(3.5));
    t.settings.update({ feast: { quotaRetryMinutes: 0.001 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.heard).toEqual(["Implement this card now. Finish with the boros-report block."]);
    expect(t.heart.notifier.list().filter((n) => n.title.includes("APP-1 paused"))).toHaveLength(1);
    const fang = t.heart.sessions.list("app").find((s) => s.kind === "fang");
    expect(fang && chatSays(t.heart, fang.id, "Resumed: the runtime accepts work again.")).toBe(true);
  });

  it("resumes a paused eat once a paused card's retry is accepted", async () => {
    const t = quotaSetup(1, () => later(3.5));
    t.settings.update({ feast: { quotaRetryMinutes: 0.001 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await paused(t);
    t.heart.economy.setEat("app", "paused", "usage");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(
      t.heart.notifier.list().some((n) => n.event === "eat.resumed" && n.body.includes("accepts work again")),
    ).toBe(true);
  });

  it("resumes a paused card and a paused eat when a reading shows the window reset early", async () => {
    const t = quotaSetup(1, () => later(3.5));
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await paused(t);
    t.heart.economy.setEat("app", "paused", "usage");
    // The first reading after the early reset: a later reset time and no percentage.
    t.heart.usage.onRateLimit("fake", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: null,
      resetsAt: later(5),
      rejected: false,
      source: "test",
    });
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.heart.notifier.list().filter((n) => n.event === "usage.reset")).toHaveLength(1);
    expect(t.heart.notifier.list().some((n) => n.event === "eat.resumed")).toBe(true);
    expect(t.heart.sessions.list("app").filter((s) => s.kind === "fang")).toHaveLength(1);
  });

  it("ends every quota pause of the project on boros resume, keeping the card's session and branch", async () => {
    const t = quotaSetup(1, () => later(3.5));
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await paused(t);
    t.heart.economy.setEat("app", "paused", "usage");
    const reply = await t.heart.resumeQuota("app");
    expect(reply).toContain("Resumed APP-1");
    expect(reply).toContain("The eat of app resumed");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.heart.sessions.list("app").filter((s) => s.kind === "fang")).toHaveLength(1);
    expect(t.backend.prs.map((p) => p.branch)).toEqual(["feat/APP-1-card-app-1"]);
    expect(t.heart.notifier.list().some((n) => n.title.includes("APP-1 cancelled"))).toBe(false);
  });

  it("says when nothing of the project is paused for quota", async () => {
    const t = quotaSetup(0, () => null);
    expect(await t.heart.resumeQuota("app")).toBe("Nothing of app is paused for quota.");
  });
});

describe("CI on the pull request", () => {
  const ship = (id: string) =>
    setup({
      respond: (opts) =>
        opts.level === "planner"
          ? `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard(id)] })}\n\`\`\``
          : opts.level === "investigator"
            ? approve
            : report("done"),
      writes: { "src/feature.ts": "export const feature = 1;\n" },
    });

  it("runs CI again when it was cancelled before running, then merges", async () => {
    const t = ship("APP-1");
    t.backend.checkStates = ["cancelled", "pending", "success"];
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.reruns).toEqual(["feat/APP-1-card-app-1"]);
    expect(t.backend.prs[0]?.merged).toBe(true);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });

  it("blocks the card when CI keeps being cancelled", async () => {
    const t = ship("APP-1");
    t.backend.checkStates = ["cancelled", "cancelled", "cancelled"];
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.reruns).toHaveLength(2);
    expect(t.backend.prs[0]?.merged).toBe(false);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("blocked");
    expect(t.backend.comments.at(-1)?.body).toContain("CI was cancelled 3 times");
  });
});

describe("a fang asking to widen its write scope", () => {
  const isJudge = (o: { instructions: string }) => o.instructions.includes("You are the boros judge");
  const judgement = (answer: Record<string, unknown>) =>
    `Judged.\n\`\`\`boros-judgement\n${JSON.stringify({ answers: [{ id: "q", ...answer }] })}\n\`\`\``;
  const grantIt = {
    verdict: "decide",
    choice: "Grant",
    rationale: "the card cannot pass without it",
    confidence: "high",
    reversalCost: "low",
    door: "two-way",
  };

  /**
   * APP-1 (scope src/**) asks `asks` times to widen its scope with `paths`, then finishes. `judge` answers the
   * judge's turns; without one the judge gives no verdict, which leaves the widening to the user's tap.
   */
  function scopeSetup(
    paths: string[] = ["package.json"],
    judge?: (text: string) => string,
    opts: { asks?: number; cards?: unknown[] } = {},
  ) {
    const heard: string[] = [];
    const judgeHeard: string[] = [];
    const asks = opts.asks ?? 1;
    const t = setup({
      respond: (o, text) => {
        if (o.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: opts.cards ?? [newCard("APP-1")] })}\n\`\`\``;
        if (isJudge(o)) {
          judgeHeard.push(text);
          return judge?.(text) ?? "No verdict.";
        }
        if (o.level === "investigator") return approve;
        heard.push(text);
        return heard.length <= asks
          ? report("needs_decision", {
              lessons: [],
              question: `The tested helper belongs in ${paths.join(", ")}, outside my scope. May I add it?`,
              scope: paths,
            })
          : report("done", { lessons: [] });
      },
      // The fang writes inside its scope and the files it asks for.
      writes: {
        "src/a.ts": "a\n",
        ...Object.fromEntries(
          paths.filter((p) => !p.startsWith("..")).map((p) => [p, "export const x = 1;\n"]),
        ),
      },
    });
    const statuses: string[] = [];
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "card.updated") statuses.push(m.status);
    });
    return { ...t, heard, judgeHeard, statuses };
  }

  it("widens a free path inside the repository at once, without asking anyone", async () => {
    const t = scopeSetup(["lib/retry.ts"]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.heard[1]).toContain("now also includes: lib/retry.ts");
    expect(t.judgeHeard).toEqual([]);
    expect(t.statuses).not.toContain("needs_decision");
    expect(t.heart.notifier.list().map((n) => n.event)).not.toContain("card.needs_decision");
    const card = t.backend.cards.get("app/APP-1");
    expect(card?.writeScope).toEqual(["src/**", "lib/retry.ts"]);
    expect(card?.status).toBe("done");
    const comment = t.backend.comments.find((c) => c.body.includes("Write scope widened"))?.body;
    expect(comment).toContain("granted by the heart");
    expect(comment).toContain("The tested helper belongs in lib/retry.ts");
  });

  it("leases the widened paths, so the scheduler keeps overlapping cards apart", async () => {
    const t = scopeSetup(["lib/retry.ts"]);
    const leases: string[][] = [];
    // Read while the card runs: the widening's comment is posted once the lease holds the new paths.
    const comment = t.backend.comment.bind(t.backend);
    t.backend.comment = async (project, card, body) => {
      if (body.includes("Write scope widened"))
        leases.push(t.heart.leases().find((l) => l.card === "APP-1")?.scopes ?? []);
      await comment(project, card, body);
    };
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(leases).toEqual([["web:src/**", "web:lib/retry.ts"]]);
  });

  it("shows the reviewer the files outside the original scope and asks a comment on each", async () => {
    const t = scopeSetup(["lib/retry.ts"]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    const chew = t.fake.sessions.find((o) => o.level === "investigator" && !isJudge(o));
    expect(chew?.instructions).toContain("- Write scope: src/**, lib/retry.ts");
    expect(chew?.instructions).toContain("## Files outside the card's original write scope");
    expect(chew?.instructions).toContain("original scope: src/**");
    expect(chew?.instructions).toContain("must comment on each");
    expect(chew?.instructions).toContain("- lib/retry.ts");
    expect(chew?.instructions).not.toContain("- src/a.ts");
  });

  it("gives the reviewer no such list when the scope was never widened", async () => {
    const t = setup({
      respond: (o) => {
        if (o.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
        return o.level === "investigator" ? approve : report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    const chew = t.fake.sessions.find((o) => o.level === "investigator");
    expect(chew?.instructions).not.toContain("## Files outside the card's original write scope");
  });

  it("has the judge decide a protected path, and widens it when the judge grants it", async () => {
    const t = scopeSetup(["package.json"], () => judgement(grantIt));
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.judgeHeard[0]).toContain("package.json: protected (**/package.json)");
    expect(t.heard[1]).toContain("judge granted it");
    expect(t.statuses).not.toContain("needs_decision");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**", "package.json"]);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.backend.comments.some((c) => c.body.includes("decided by the judge"))).toBe(true);
    expect(t.heart.decisions.list("app", "APP-1")[0]).toMatchObject({ kind: "write-scope", origin: "judge" });
  });

  it("applies the protected patterns a project adds in its settings", async () => {
    const t = scopeSetup(["lib/retry.ts"], () => judgement({ verdict: "deny", why: "lib is frozen" }));
    t.settings.update({ scope: { projects: { app: ["lib/**"] } } });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.judgeHeard[0]).toContain("lib/retry.ts: protected (lib/**)");
    expect(t.heard[1]).toContain("lib is frozen");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**"]);
  });

  it("never grants a path outside the repository, whatever the judge chooses", async () => {
    const t = scopeSetup(["../other/x.ts"], () => judgement(grantIt));
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.heard.length >= 2);
    expect(t.judgeHeard[0]).toContain("../other/x.ts: it leaves the repository");
    expect(t.judgeHeard[0]).not.toContain("Grant:");
    expect(t.heard[1]).toContain("follow-up card");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**"]);
    t.heart.runner.cancel("app", "APP-1", "test over");
    await t.heart.idle();
  });

  it("lets the judge hand a change that overlaps a running card's scope to that card", async () => {
    const t = scopeSetup(
      ["lib/retry.ts"],
      () =>
        judgement({
          ...grantIt,
          choice: "Hand the change to APP-2",
          rationale: "APP-2 owns lib",
        }),
      { cards: [newCard("APP-1"), newCard("APP-2", { writeScope: ["lib/**"] })] },
    );
    await createCards(t.heart, []);
    t.db.run(
      `INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', 'APP-2', '${JSON.stringify([{ repo: "web", glob: "lib/**" }])}', '2026-01-01')`,
    );
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heard.length >= 2);
    expect(t.judgeHeard[0]).toContain("overlaps the write scope of running card APP-2");
    expect(t.judgeHeard[0]).toContain("Hand the change to APP-2");
    expect(t.judgeHeard[0]).toContain("Leave it to a follow-up card");
    expect(t.heard[1]).toContain("handed this change to APP-2");
    const handed = t.backend.comments.find((c) => c.body.includes("A change handed over from APP-1"));
    expect(handed?.card).toBe("APP-2");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**"]);
    t.heart.runner.cancel("app", "APP-1", "test over");
    await t.heart.idle();
  });

  it("waits for the user's tap after the judge denied 3 widenings of the card", async () => {
    const t = scopeSetup(["package.json"], () => judgement({ verdict: "deny", why: "not needed" }), {
      asks: 4,
    });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() =>
      t.heart.listPendingActions().some((a) => a.summary.includes("Widen APP-1's write scope")),
    );
    expect(t.judgeHeard).toHaveLength(3);
    expect(t.heard[3]).toContain("waits for the user's tap");
    t.heart.runner.cancel("app", "APP-1", "test over");
    await t.heart.idle();
  });

  it("asks the user's tap when the judge gives no verdict, then the card finishes with the new files", async () => {
    const t = scopeSetup();
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() =>
      t.heart.listPendingActions().some((a) => a.summary.includes("Widen APP-1's write scope")),
    );
    const pending = t.heart.listPendingActions().find((a) => a.summary.includes("Widen APP-1's write scope"));
    expect(pending).toMatchObject({ confirm: "tap" });
    expect(pending?.sessionId).toBe(t.heart.runner.fangOf("app", "APP-1"));
    expect(pending?.sessionId).toBeTruthy();
    expect(pending?.summary).toContain("package.json");
    const asked = t.heart.notifier.list().find((n) => n.event === "card.needs_decision");
    expect(asked?.body).toContain("May I add it?");
    expect(asked?.body).toContain("package.json");
    await t.heart.approveAction(pending?.id ?? "");
    await t.heart.idle();
    expect(t.heard[1]).toContain("now also includes: package.json");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**", "package.json"]);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.backend.comments.some((c) => c.body.includes("approved by the user"))).toBe(true);
  });

  it("keeps the issue in progress when the scope is widened while the fang works", async () => {
    const t = scopeSetup();
    const written: string[] = [];
    const update = t.backend.updateCard.bind(t.backend);
    t.backend.updateCard = async (project, card) => {
      written.push(card.status);
      await update(project, card);
    };
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.heart.listPendingActions().length > 0);
    await t.heart.approveAction(t.heart.listPendingActions()[0]?.id ?? "");
    await t.heart.idle();
    expect(written).toEqual(["in_progress"]);
  });

  it("never widens it from a chat answer", async () => {
    const t = scopeSetup();
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.heart.listPendingActions().length > 0);
    const fang = t.heart.sessions.list("app").find((s) => s.kind === "fang")?.id ?? "";
    await t.heart.chat(fang, "1");
    await t.heart.idle();
    expect(t.heard[1]).toContain("Your write scope was not widened");
    expect(t.heart.listPendingActions()).toEqual([]);
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**"]);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("blocked");
  });
});

describe("a card whose fang finishes past its token budget", () => {
  it("goes on to review and merge instead of asking the user for more budget", async () => {
    const t = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1", { tokenBudget: 100 })] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        return report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });
});

describe("a card that passes its token budget while its fang still asks (the FIX-28 sequence)", () => {
  // The fake agent reports 150 tokens per turn so far: a budget of 100 is passed on the first turn, the budget
  // extended there (150 used + 100 more) on the second.
  function overBudget(turns: Array<Record<string, unknown> & { status: string }>) {
    const heard: string[] = [];
    const t = setup({
      respond: (o, text) => {
        if (o.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1", { tokenBudget: 100 })] })}\n\`\`\``;
        if (o.level === "investigator") return approve;
        heard.push(text);
        const { status, ...extra } = turns[heard.length - 1] ?? { status: "done" };
        return report(status, { lessons: [], decisions: [], ...extra });
      },
      writes: { "src/a.ts": "a\n", "lib/retry.ts": "export const x = 1;\n" },
    });
    return { ...t, heard };
  }
  const widening = {
    status: "needs_decision",
    question: "The tested helper belongs in lib/retry.ts. May I add it?",
    scope: ["lib/retry.ts"],
  };
  const needsYou = (h: Heart) =>
    h.notifier
      .list()
      .filter((n) => ["card.needs_decision", "card.research_request", "card.one_way_door"].includes(n.event));
  const bite = async (t: ReturnType<typeof overBudget>) => {
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
  };

  it("grants the write-scope request at once and finishes without asking the user", async () => {
    const t = overBudget([widening]);
    await bite(t);
    await t.heart.idle();
    expect(t.heard[1]).toContain("now also includes: lib/retry.ts");
    expect(needsYou(t.heart)).toEqual([]);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });

  it("records the automatic extension in the digest until the user acknowledges it", async () => {
    const t = overBudget([widening]);
    await bite(t);
    await t.heart.idle();
    await t.heart.digestOf("app");
    const item = (await t.heart.digestOf("app")).items.find((i) => i.ref === "budget:APP-1");
    expect(item).toMatchObject({ kind: "action", card: "APP-1", verbs: [] });
    expect(item?.detail).toContain("from 100 to 250 tokens");
  });

  it("blocks the card with the cause and the fang's question on the second overrun", async () => {
    const t = overBudget([
      widening,
      { status: "needs_decision", question: "Which database?", options: ["sqlite", "postgres"] },
    ]);
    await bite(t);
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("blocked");
    expect(needsYou(t.heart)).toEqual([]);
    const why = t.backend.comments.find((c) => c.body.includes("boros stopped this card"))?.body;
    expect(why).toContain("Token budget exhausted twice");
    expect(why).toContain("Which database?");
    expect(why).toContain("2. postgres");
  });

  it("stores the second overrun as budget_exhausted and never retries it automatically", async () => {
    const t = overBudget([widening, { status: "needs_decision", question: "Which database?" }]);
    await bite(t);
    await t.heart.idle();
    const why = t.backend.comments.find((c) => c.body.includes("boros stopped this card"))?.body;
    expect(why).toContain("**Cause:** `budget_exhausted`");
    expect(why).toContain("No automatic retry");
    expect(t.heart.recovery.get("app", "APP-1")).toMatchObject({ cause: "budget_exhausted", dueAt: null });
  });

  it("still grants a free write-scope request that arrives with the second overrun, for the retry", async () => {
    const t = overBudget([{ status: "needs_decision", question: "Go on?", irreversible: true }, widening]);
    await bite(t);
    await until(() => needsYou(t.heart).length > 0);
    await t.heart.chat(t.heart.runner.fangOf("app", "APP-1") ?? "", "yes");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("blocked");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**", "lib/retry.ts"]);
  });

  it("notifies the fang's own question and every option, however long", async () => {
    const question = `Drop the old table now? ${"It holds the legacy rows. ".repeat(20)}`.trim();
    const t = overBudget([
      { status: "needs_decision", question, options: ["drop it", "keep it"], irreversible: true },
    ]);
    await bite(t);
    await until(() => needsYou(t.heart).length > 0);
    const [note] = needsYou(t.heart);
    expect(note?.event).toBe("card.one_way_door");
    expect(note?.body).toContain(question);
    expect(note?.body).toContain("1. drop it\n2. keep it");
    expect(note?.body).not.toContain("Token budget");
    t.heart.runner.cancel("app", "APP-1", "test over");
    await t.heart.idle();
  });
});

describe("findings about a file that changed on main since the card started", () => {
  it("do not become FIX cards: they may be fixed already", async () => {
    let repo = "";
    const t = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        // While the fang works, another merge fixes lib/shell.ts on main.
        writeFileSync(join(repo, "lib/shell.ts"), "\n");
        git(repo, "commit", "-qam", "fix shell on main");
        return report("done", {
          lessons: [],
          findings: [
            { title: "Unused import", path: "lib/shell.ts", detail: "unused import in lib/shell.ts" },
          ],
        });
      },
      writes: { "src/a.ts": "a\n" },
    });
    // lib/shell.ts exists when the card starts, and main fixes it while the card runs.
    repo = t.code;
    mkdirSync(join(t.code, "lib"), { recursive: true });
    writeFileSync(join(t.code, "lib/shell.ts"), "import x;\n");
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "shell");
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect([...t.backend.cards.keys()].filter((k) => k.includes("FIX"))).toEqual([]);
    const fang = t.heart.sessions.list("app").find((s) => s.kind === "fang")?.id ?? "";
    expect(t.heart.sessions.messages(fang).some((m) => m.text.includes("lib/shell.ts changed on main"))).toBe(
      true,
    );
  });
});

describe("backlog cards (ADR 0020)", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
  const idea = (id: string, backlog: string, extra: Record<string, unknown> = {}) => ({
    id,
    title: `Idea ${id}`,
    repo: "web",
    type: "feat",
    description: `What ${id} is about.`,
    backlog,
    ...extra,
  });
  const fields = {
    writeScope: ["src/**"],
    acceptance: ["it works"],
    tokenBudget: 400000,
    risk: "medium",
    skills: ["implement-card"],
  };

  function backlogHead() {
    const fangHeard: string[] = [];
    let next = "ok";
    const env = setup({
      respond: (opts, text) => {
        if (opts.level === "planner") {
          const answer = next;
          next = "ok";
          return answer;
        }
        if (opts.level === "investigator") return approve;
        fangHeard.push(text);
        return report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    const head = env.heart.head("app");
    const say = async (answer: string) => {
      next = answer;
      await env.heart.chat(head.id, "do it");
    };
    const chat = () =>
      env.heart.sessions
        .messages(head.id)
        .filter((m) => m.role === "system")
        .map((m) => m.text);
    const card = (id: string) => env.backend.cards.get(`app/${id}`);
    /** The head creates cards: they exist at once (ADR 0026). */
    const create = async (...cards: unknown[]) => {
      await say(block({ action: "create_cards", cards }));
    };
    return { ...env, head, say, create, chat, card, fangHeard };
  }

  it("creates backlog cards from an id, title, repo, type and description, in their lane", async () => {
    const t = backlogHead();
    await t.say(
      block({ action: "create_cards", cards: [idea("APP-1", "near-term"), idea("APP-2", "long-term")] }),
    );
    expect(t.card("APP-1")).toMatchObject({
      status: "backlog",
      backlog: "near-term",
      description: "What APP-1 is about.",
      writeScope: [],
      acceptance: [],
    });
    expect(t.card("APP-2")).toMatchObject({ status: "backlog", backlog: "long-term" });
    expect(t.chat()).toContain(
      "Created 2 card(s): APP-1 (#1, backlog near-term), APP-2 (#2, backlog long-term)",
    );
  });

  it("refuses a backlog card without a description", async () => {
    const t = backlogHead();
    await t.say(block({ action: "create_cards", cards: [idea("APP-1", "near-term", { description: "" })] }));
    expect(t.card("APP-1")).toBeUndefined();
    expect(
      t.chat().some((m) => m.startsWith("Action create_cards (APP-1) rejected: cards.0.description")),
    ).toBe(true);
  });

  it("still requires the full fields of a ready card", async () => {
    const t = backlogHead();
    await t.say(block({ action: "create_cards", cards: [newCard("APP-1", { writeScope: [] })] }));
    expect(t.card("APP-1")).toBeUndefined();
    expect(t.chat().some((m) => m.includes("cards.0.writeScope"))).toBe(true);
  });

  it("never starts a backlog card: not with eat, nor with bite", async () => {
    const t = backlogHead();
    await t.say(block({ action: "create_cards", cards: [idea("APP-1", "near-term")] }));
    expect(await t.heart.command("app", "eat")).toContain("nothing started");
    expect(await t.heart.command("app", "bite")).toContain("No card is ready");
    expect(await t.heart.command("app", "bite", "APP-1")).toBe("APP-1 is backlog, not ready.");
    await t.heart.idle();
    expect(t.heart.runningCards()).toEqual([]);
    expect(t.fangHeard).toEqual([]);
    expect(t.card("APP-1")?.status).toBe("backlog");
    await t.heart.command("app", "bask");
  });

  it("lists backlog cards in the head's status file with their lane and description", async () => {
    const t = backlogHead();
    await t.say(block({ action: "create_cards", cards: [idea("APP-1", "long-term")] }));
    const project = t.heart.projects.get("app");
    await t.heart.cards(project);
    await t.heart.status.write(project);
    const cards = readFileSync(join(t.heart.status.dir("app"), "cards.md"), "utf8");
    expect(cards).toContain("## APP-1 Idea APP-1");
    expect(cards).toContain("- status: backlog · lane: long-term");
    expect(cards).toContain("- description: What APP-1 is about.");
  });

  it("promotes a backlog card to Ready with its full fields at once", async () => {
    const t = backlogHead();
    await t.say(block({ action: "create_cards", cards: [idea("APP-1", "near-term")] }));
    await t.say(block({ action: "promote_card", card: "APP-1", fields }));
    expect(t.heart.listPendingActions()).toEqual([]);
    const promoted = t.card("APP-1");
    expect(promoted).toMatchObject({
      status: "ready",
      writeScope: ["src/**"],
      acceptance: ["it works"],
      tokenBudget: 400000,
      risk: "medium",
      skills: ["implement-card"],
      description: "What APP-1 is about.",
    });
    expect(promoted?.backlog).toBeUndefined();
    expect(t.backend.comments.at(-1)?.body).toContain("promoted this card from the near-term backlog");
  });

  it("never bites a card by id while it waits for another card", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"), newCard("APP-2", { dependsOn: ["APP-1"] }));
    expect(await t.heart.command("app", "bite", "APP-2")).toBe(
      "APP-2 cannot start yet: it waits for APP-1 (ready).",
    );
    await t.heart.idle();
    expect(t.fangHeard).toEqual([]);
    expect(t.card("APP-2")?.status).toBe("ready");
    await t.heart.command("app", "bask");
  });

  it("refuses cards that depend on a cancelled or unknown card", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"));
    const project = t.heart.projects.get("app");
    const one = t.card("APP-1");
    if (one) await t.backend.setStatus(project, one, "cancelled");
    await t.create(newCard("APP-2", { dependsOn: ["APP-1"] }), newCard("APP-3", { dependsOn: ["APP-9"] }));
    expect(t.card("APP-2")).toBeUndefined();
    expect(t.chat().some((m) => m.includes("APP-2 depends on APP-1 (cancelled)"))).toBe(true);
  });

  it("accepts a dependency on a card created in the same action", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"), newCard("APP-2", { dependsOn: ["APP-1"] }));
    expect(t.card("APP-2")?.dependsOn).toEqual(["APP-1"]);
  });

  it("refuses to promote a card that depends on a cancelled card", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"), idea("APP-2", "near-term"));
    const project = t.heart.projects.get("app");
    const one = t.card("APP-1");
    if (one) await t.backend.setStatus(project, one, "cancelled");
    await t.say(
      block({ action: "promote_card", card: "APP-2", fields: { ...fields, dependsOn: ["APP-1"] } }),
    );
    expect(t.chat().some((m) => m.includes("APP-2 depends on APP-1 (cancelled)"))).toBe(true);
    expect(t.card("APP-2")?.status).toBe("backlog");
  });

  it("refuses cards that consume a contract no card produces, naming the contracts that exist", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1", { produces: ["contract:auth-api@v1"] }));
    await t.create(newCard("APP-2", { consumes: ["the auth API from APP-1"] }));
    expect(t.card("APP-2")).toBeUndefined();
    expect(
      t
        .chat()
        .some(
          (m) =>
            m.includes("APP-2 consumes the auth API from APP-1, which no unfinished or done card produces") &&
            m.includes("(contract:auth-api@v1)"),
        ),
    ).toBe(true);
  });

  it("accepts a contract produced by a card of the same action", async () => {
    const t = backlogHead();
    await t.create(
      newCard("APP-1", { produces: ["contract:api@v1"] }),
      newCard("APP-2", { consumes: ["contract:api@v1"] }),
    );
    expect(t.card("APP-2")?.consumes).toEqual(["contract:api@v1"]);
  });

  it("refuses to promote a card that consumes a contract no card produces", async () => {
    const t = backlogHead();
    await t.create(idea("APP-1", "near-term"));
    await t.say(
      block({ action: "promote_card", card: "APP-1", fields: { ...fields, consumes: ["nothing@v1"] } }),
    );
    expect(
      t
        .chat()
        .some((m) => m.includes("APP-1 consumes nothing@v1, which no unfinished or done card produces")),
    ).toBe(true);
    expect(t.card("APP-1")?.status).toBe("backlog");
  });

  it("fixes a card's contracts, title and description in place, on the same issue", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1", { produces: ["contract:api@v1"] }), newCard("APP-2"));
    const issue = t.card("APP-2")?.issue;
    await t.say(
      block({
        action: "update_card",
        card: "APP-2",
        reason: "it uses APP-1's API",
        changes: {
          consumes: ["contract:api@v1"],
          produces: ["contract:ui@v1"],
          title: "Use the API",
          description: "The screen calls the API.",
        },
      }),
    );
    expect(t.card("APP-2")).toMatchObject({
      id: "APP-2",
      issue,
      status: "ready",
      title: "Use the API",
      description: "The screen calls the API.",
      consumes: ["contract:api@v1"],
      produces: ["contract:ui@v1"],
    });
    expect(t.backend.comments.at(-1)?.body).toMatch(/Changed: .*consumes.*produces/);
  });

  it("refuses an update whose consumes no card produces, keeping the card as it was", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1", { produces: ["contract:api@v1"] }), newCard("APP-2"));
    await t.say(
      block({ action: "update_card", card: "APP-2", reason: "x", changes: { consumes: ["contract:API"] } }),
    );
    expect(
      t.chat().some((m) => m.includes("APP-2 consumes contract:API") && m.includes("(contract:api@v1)")),
    ).toBe(true);
    expect(t.card("APP-2")?.consumes).toEqual([]);
  });

  it("never lists a Ready card as skipped when a running or done card produces its contract", async () => {
    const t = backlogHead();
    const project = t.heart.projects.get("app");
    const stored = (id: string, extra: Partial<Card>) =>
      Card.parse({
        ...newCard(id),
        project: "app",
        status: "ready",
        createdAt: "2026-12-05T00:00:00Z",
        ...extra,
      });
    await t.backend.createCard(project, stored("APP-1", { status: "done", produces: ["contract:api@v1"] }));
    await t.backend.createCard(
      project,
      stored("APP-2", { status: "in_progress", produces: ["contract:ui@v1"] }),
    );
    await t.backend.createCard(
      project,
      stored("APP-3", { consumes: ["contract:api@v1"], writeScope: ["a/**"] }),
    );
    await t.backend.createCard(
      project,
      stored("APP-4", { consumes: ["contract:ui@v1"], writeScope: ["b/**"] }),
    );
    await t.backend.createCard(project, stored("APP-5", { consumes: ["nobody's"], writeScope: ["c/**"] }));
    const rattle = await t.heart.command("app", "rattle");
    expect(rattle).toContain("- skipped: APP-5: it consumes nobody's");
    expect(rattle).not.toContain("skipped: APP-3");
    expect(rattle).not.toContain("skipped: APP-4");
  });

  it("skips only a Ready card whose contract nobody produces: every other card runs", async () => {
    const t = backlogHead();
    const project = t.heart.projects.get("app");
    const stored = (id: string, extra: Partial<Card>) =>
      Card.parse({
        ...newCard(id),
        project: "app",
        status: "ready",
        createdAt: "2026-12-05T00:00:00Z",
        ...extra,
      });
    await t.backend.createCard(project, stored("APP-1", { produces: ["contract:api@v1"] }));
    await t.backend.createCard(
      project,
      stored("APP-2", { consumes: ["the API of APP-1"], writeScope: ["docs/**"] }),
    );

    const reply = await t.heart.command("app", "eat");
    expect(reply).toContain("Eating app: running APP-1.");
    expect(reply).toContain("- APP-2 consumes the API of APP-1, which no unfinished or done card produces");
    expect(t.heart.runningCards()).not.toContain("app/APP-2");
    expect(await t.heart.command("app", "bite", "APP-2")).toContain(
      "APP-2 cannot start: it consumes the API of APP-1",
    );

    await t.heart.status.write(project);
    const cards = readFileSync(join(t.heart.status.dir("app"), "cards.md"), "utf8");
    expect(cards).toContain(
      "Contracts produced by unfinished or done cards (copy them exactly into consumes):\n- contract:api@v1",
    );
    expect(cards).toContain("- consumes: the API of APP-1 · produces: none");
    expect(cards).toContain("- skipped by the scheduler: it consumes the API of APP-1");
    const digest = await t.heart.digest.view("app");
    expect(digest.idle.some((l) => l.startsWith("APP-2 is skipped: it consumes the API of APP-1"))).toBe(
      true,
    );
    expect(await t.heart.command("app", "rattle")).toContain(
      "- skipped: APP-2: it consumes the API of APP-1",
    );

    await t.heart.command("app", "bask");
    await t.heart.idle();
    expect(t.card("APP-1")?.status).toBe("done");
    expect(t.card("APP-2")?.status).toBe("ready");
  });

  it("never fails on, nor deletes, what others put in the status folder", async () => {
    const t = backlogHead();
    const project = t.heart.projects.get("app");
    const dir = t.heart.status.dir("app");
    mkdirSync(join(dir, ".claude", ".cc-writes"), { recursive: true });
    writeFileSync(join(dir, "notes.txt"), "mine\n");
    writeFileSync(join(dir, "GONE-1.transcript.md"), "stale\n");
    await t.heart.status.write(project);
    expect(existsSync(join(dir, ".claude", ".cc-writes"))).toBe(true);
    expect(existsSync(join(dir, "notes.txt"))).toBe(true);
    expect(existsSync(join(dir, "GONE-1.transcript.md"))).toBe(false);
  });

  it("files a problem of the heart itself as a FIX card for the file it came from, once", async () => {
    const t = backlogHead();
    t.heart.projects.upsert({
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: t.paths.repo, github: "me/boros" }],
    });
    const failure = () => {
      const e = new Error("Path is a directory: rm returned EISDIR /x/.claude");
      e.stack = `Error: Path is a directory\n    at rmSync (node:fs:1:1)\n    at StatusBoard.write (${join(t.paths.repo, "apps/heart/src/status/board.ts")}:102:44)`;
      return e;
    };
    await t.heart.reportProblem(failure(), "status files");
    await t.heart.reportProblem(failure(), "status files");
    const fixes = [...t.backend.cards.values()].filter(
      (c) => c.project === "boros" && c.id.startsWith("FIX-"),
    );
    expect(fixes).toHaveLength(1);
    expect(fixes[0]).toMatchObject({ status: "ready", writeScope: ["apps/heart/src/status/board.ts"] });
    expect(fixes[0]?.acceptance[0]).toContain("EISDIR");
  });

  it("lists the ids of finished cards in the head's status file, so they are never reused", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"), newCard("APP-2"));
    const project = t.heart.projects.get("app");
    const one = t.card("APP-1");
    if (one) await t.backend.setStatus(project, one, "cancelled");
    await t.heart.cards(project);
    await t.heart.status.write(project);
    const cards = readFileSync(join(t.heart.status.dir("app"), "cards.md"), "utf8");
    expect(cards).toContain("Ids of done and cancelled cards (never reuse them): APP-1");
  });

  it("promotes a card that one listing from GitHub left out", async () => {
    const t = backlogHead();
    await t.say(block({ action: "create_cards", cards: [idea("APP-1", "near-term")] }));
    const list = t.backend.listCards.bind(t.backend);
    let calls = 0;
    t.backend.listCards = async (project) => {
      const cards = await list(project);
      // The chat refreshes the board first (call 0); the promotion's own read (call 1) leaves the card out.
      return calls++ === 1 ? cards.filter((c) => c.id !== "APP-1") : cards;
    };
    await t.say(block({ action: "promote_card", card: "APP-1", fields }));
    expect(t.card("APP-1")?.status).toBe("ready");
    expect(t.logged.some((l) => l.startsWith("warn") && l.includes("APP-1"))).toBe(true);
  });

  it("logs a head action that fails", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"));
    await t.say(block({ action: "promote_card", card: "APP-1", fields }));
    expect(t.logged).toContainEqual(expect.stringMatching(/^warn .*APP-1 is ready, not in the backlog/));
  });

  it("removes a cancelled card's worktree, keeping its unfinished work on its branch", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"));
    // Left by a run the heart no longer tracks (a restart, say), with work never committed.
    const worktree = join(t.paths.worktrees, "app", "APP-1");
    git(t.code, "worktree", "add", "-q", "-b", "feat/APP-1-left", worktree, "main");
    writeFileSync(join(worktree, "left.ts"), "left\n");

    await t.say(block({ action: "cancel_card", card: "APP-1", reason: "not needed" }));
    expect(t.card("APP-1")?.status).toBe("cancelled");
    expect(existsSync(worktree)).toBe(false);
    expect(git(t.code, "log", "-1", "--format=%s", "feat/APP-1-left")).toContain("wip(APP-1)");
    expect(git(t.code, "ls-tree", "-r", "--name-only", "feat/APP-1-left")).toContain("left.ts");
  });

  it("refuses to promote a card that is not in the backlog", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"));
    await t.say(block({ action: "promote_card", card: "APP-1", fields }));
    expect(t.chat().some((m) => m.includes("APP-1 is ready, not in the backlog"))).toBe(true);
  });

  it("edits a backlog card in place with update_card, keeping it in the backlog", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"), idea("APP-2", "near-term"));
    const issue = t.card("APP-2")?.issue;
    await t.say(
      block({
        action: "update_card",
        card: "APP-2",
        reason: "it grew",
        changes: {
          title: "Bigger idea",
          description: "More of it.",
          acceptance: ["it is bigger"],
          dependsOn: ["APP-1"],
          lane: "long-term",
          priorityCritical: true,
        },
      }),
    );
    expect(t.card("APP-2")).toMatchObject({
      issue,
      status: "backlog",
      backlog: "long-term",
      title: "Bigger idea",
      description: "More of it.",
      acceptance: ["it is bigger"],
      dependsOn: ["APP-1"],
      priorityCritical: true,
      writeScope: [],
    });
    expect(t.backend.comments.at(-1)?.body).toMatch(/Changed: .*priorityCritical, lane/);
  });

  it("shows the head what it may replace on a backlog card: criteria, dependencies and priority", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"), idea("APP-2", "near-term"));
    await t.say(
      block({
        action: "update_card",
        card: "APP-2",
        reason: "x",
        changes: { acceptance: ["first", "second"], dependsOn: ["APP-1"], priorityCritical: true },
      }),
    );
    const project = t.heart.projects.get("app");
    await t.heart.cards(project);
    await t.heart.status.write(project);
    const cards = readFileSync(join(t.heart.status.dir("app"), "cards.md"), "utf8");
    expect(cards).toContain("- status: backlog · lane: near-term · priority: critical");
    expect(cards).toContain("- depends on: APP-1");
    expect(cards).toContain("- acceptance:\n  - first\n  - second");
  });

  it("refuses a lane on a card that is not in the backlog", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"));
    await t.say(block({ action: "update_card", card: "APP-1", reason: "x", changes: { lane: "long-term" } }));
    expect(t.chat().some((m) => m.includes("APP-1 is ready: only a backlog card has a lane"))).toBe(true);
    expect(t.card("APP-1")?.backlog).toBeUndefined();
  });

  it("undoes an edit of a backlog card, restoring its lane", async () => {
    const t = backlogHead();
    await t.create(idea("APP-1", "near-term"));
    await t.say(block({ action: "update_card", card: "APP-1", reason: "x", changes: { lane: "long-term" } }));
    const entry = t.heart.undoLog.list("app").find((e) => e.action === "update_card");
    await t.heart.undo(entry?.id ?? "");
    expect(t.card("APP-1")).toMatchObject({ status: "backlog", backlog: "near-term" });
  });

  it.each([
    { from: false, to: true, listed: "priority critical" },
    { from: true, to: false, listed: "priority normal" },
  ])("changes a Ready card to $listed with update_card, and undo restores it", async (c) => {
    const t = backlogHead();
    await t.create(newCard("APP-1", { priorityCritical: c.from }));
    await t.say(
      block({ action: "update_card", card: "APP-1", reason: "x", changes: { priorityCritical: c.to } }),
    );
    expect(t.card("APP-1")).toMatchObject({ status: "ready", priorityCritical: c.to });
    expect(t.backend.comments.at(-1)?.body).toContain("Changed: priorityCritical.");
    const entry = t.heart.undoLog.list("app").find((e) => e.action === "update_card");
    expect(entry).toMatchObject({ card: "APP-1", undoable: true });
    expect(entry?.summary).toContain(c.listed);

    await t.heart.undo(entry?.id ?? "");
    expect(t.card("APP-1")).toMatchObject({ status: "ready", priorityCritical: c.from });
  });

  it("starts a Ready fix made critical with update_card before an older one", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1", { type: "fix" }), newCard("APP-2", { type: "fix" }));
    await t.say(
      block({ action: "update_card", card: "APP-2", reason: "x", changes: { priorityCritical: true } }),
    );
    expect(await t.heart.command("app", "bite")).toContain("APP-2");
    await t.heart.idle();
    expect(t.card("APP-1")?.status).toBe("ready");
  });

  it("decides a backlog card's write scope only by promoting it", async () => {
    const t = backlogHead();
    await t.say(block({ action: "create_cards", cards: [idea("APP-1", "near-term")] }));
    await t.say(
      block({ action: "update_card", card: "APP-1", reason: "x", changes: { writeScope: ["src/**"] } }),
    );
    expect(t.chat().some((m) => m.includes("promote it with promote_card"))).toBe(true);
    expect(t.card("APP-1")?.writeScope).toEqual([]);
  });

  it("refuses a promotion without the fields the interview decides", async () => {
    const t = backlogHead();
    await t.say(block({ action: "create_cards", cards: [idea("APP-1", "near-term")] }));
    await t.say(block({ action: "promote_card", card: "APP-1", fields: { writeScope: ["src/**"] } }));
    expect(t.heart.listPendingActions()).toEqual([]);
    expect(
      t.chat().some((m) => m.startsWith("Action promote_card (APP-1) rejected: fields.acceptance")),
    ).toBe(true);
  });
});

describe("a failed action stops the ones that depend on it (FIX-49)", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
  const idea = (id: string, description: string) => ({
    id,
    title: `Idea ${id}`,
    repo: "web",
    type: "feat",
    description,
    backlog: "near-term",
  });
  /** HEART-77 takes over what HEART-31 was about, then HEART-31 is cancelled: both in one message. */
  const absorb = block({
    action: "update_card",
    card: "APP-77",
    reason: "it takes over APP-31",
    changes: { description: "Operator actions, and diagnosing failures." },
  });
  const retire = block({ action: "cancel_card", card: "APP-31", reason: "folded into APP-77" });

  async function twoIdeas() {
    let next = "ok";
    const env = setup({
      respond: (opts) => {
        if (opts.level !== "planner") return "ok";
        const answer = next;
        next = "ok";
        return answer;
      },
    });
    const head = env.heart.head("app");
    const say = async (...blocks: string[]) => {
      next = blocks.join("\n");
      await env.heart.chat(head.id, "do it");
    };
    const chat = () =>
      env.heart.sessions
        .messages(head.id)
        .filter((m) => m.role === "system")
        .map((m) => m.text);
    const card = (id: string) => env.backend.cards.get(`app/${id}`);
    await say(
      block({
        action: "create_cards",
        cards: [idea("APP-31", "Diagnose failures."), idea("APP-77", "Operator actions.")],
      }),
    );
    const failUpdates = () => {
      const update = env.backend.updateCard.bind(env.backend);
      env.backend.updateCard = async (...args: Parameters<CardsBackend["updateCard"]>) => {
        if (args[1].id === "APP-77") throw new Error("GitHub refused APP-77");
        return update(...args);
      };
    };
    return { ...env, say, chat, card, failUpdates };
  }

  it("updates the backlog card that takes over, then cancels the other (HEART-31/HEART-77)", async () => {
    const t = await twoIdeas();
    await t.say(absorb, retire);
    expect(t.card("APP-77")).toMatchObject({
      status: "backlog",
      description: "Operator actions, and diagnosing failures.",
    });
    expect(t.card("APP-31")?.status).toBe("cancelled");
  });

  it("never cancels a card whose replacement was not updated, and says why", async () => {
    const t = await twoIdeas();
    t.failUpdates();
    await t.say(absorb, retire);
    expect(t.card("APP-31")?.status).toBe("backlog");
    expect(t.chat()).toContain(
      "Action cancel_card (APP-31) not run: it depends on Action update_card (APP-77), which failed: GitHub refused APP-77. Fix that and send both again.",
    );
  });

  it("holds the cancellation back even when it is written first", async () => {
    const t = await twoIdeas();
    t.failUpdates();
    await t.say(retire, absorb);
    expect(t.card("APP-31")?.status).toBe("backlog");
  });

  it("does not run a command on a card whose update failed", async () => {
    const t = await twoIdeas();
    t.failUpdates();
    await t.say(absorb, block({ action: "run_command", command: "bite", card: "APP-77" }));
    expect(t.chat()).toContain(
      "Action run_command not run: it depends on Action update_card (APP-77), which failed: GitHub refused APP-77. Fix that and send both again.",
    );
  });

  it("runs a command after the message's cancellations", async () => {
    const t = await twoIdeas();
    const seen: Array<string | undefined> = [];
    t.heart.command = async () => {
      seen.push(t.card("APP-31")?.status);
      return "ok";
    };
    await t.say(block({ action: "run_command", command: "eat" }), retire);
    expect(seen).toEqual(["cancelled"]);
  });

  it("treats a refused block as a failed action", async () => {
    const t = await twoIdeas();
    await t.say(
      block({ action: "update_card", card: "APP-77", reason: "x", changes: { type: "fix" } }),
      retire,
    );
    expect(t.card("APP-31")?.status).toBe("backlog");
    expect(
      t
        .chat()
        .some((m) =>
          m.startsWith("Action cancel_card (APP-31) not run: it depends on Action update_card (APP-77)"),
        ),
    ).toBe(true);
  });

  it("keeps a card that a failed action takes content from", async () => {
    const t = await twoIdeas();
    t.failUpdates();
    await t.say(
      block({ action: "update_card", card: "APP-77", reason: "x", changes: { description: "With APP-31." } }),
      block({ action: "cancel_card", card: "APP-31", reason: "no longer needed" }),
    );
    expect(t.card("APP-31")?.status).toBe("backlog");
  });

  it("skips what depends on a skipped action", async () => {
    const t = await twoIdeas();
    t.failUpdates();
    await t.say(
      absorb,
      block({
        action: "update_card",
        card: "APP-31",
        reason: "moved to APP-77",
        changes: { title: "Moved" },
      }),
      block({ action: "update_card", card: "APP-31", reason: "again", changes: { title: "Moved twice" } }),
    );
    expect(t.card("APP-31")?.title).toBe("Idea APP-31");
  });

  it("skips what names a card that could not be created", async () => {
    const t = await twoIdeas();
    await t.say(
      block({ action: "create_cards", cards: [newCard("APP-?1", { dependsOn: ["APP-999"] })] }),
      block({ action: "cancel_card", card: "APP-31", reason: "replaced by APP-?1" }),
    );
    expect(t.card("APP-31")?.status).toBe("backlog");
  });

  it("still runs the actions that do not depend on the failed one", async () => {
    const t = await twoIdeas();
    t.failUpdates();
    await t.say(
      block({ action: "update_card", card: "APP-77", reason: "x", changes: { title: "Renamed" } }),
      block({ action: "cancel_card", card: "APP-31", reason: "not wanted" }),
    );
    expect(t.card("APP-31")?.status).toBe("cancelled");
  });
});

describe("the user edits backlog and Ready cards", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;

  /** APP-1 is Ready, APP-2 a near-term backlog card. The fang waits for an answer, so a bitten card stays running. */
  async function editable() {
    const headHeard: string[] = [];
    let next = "ok";
    const env = setup({
      respond: (opts, text) => {
        if (opts.level === "planner") {
          headHeard.push(text);
          const answer = next;
          next = "ok";
          return answer;
        }
        if (opts.level === "investigator") return approve;
        return report("needs_decision", {
          question: "Which?",
          options: ["a", "b"],
          recommendation: "a",
          irreversible: true,
        });
      },
    });
    const head = env.heart.head("app");
    const say = async (answer: string) => {
      next = answer;
      await env.heart.chat(head.id, "do it");
    };
    await say(
      block({
        action: "create_cards",
        cards: [
          newCard("APP-1"),
          {
            id: "APP-2",
            title: "Idea",
            repo: "web",
            type: "feat",
            description: "An idea.",
            backlog: "near-term",
          },
        ],
      }),
    );
    const events: unknown[] = [];
    env.heart.hub.subscribe("*", (msg) => {
      if (msg.type === "card.updated") events.push(msg);
    });
    const { app } = createApp({
      heart: env.heart,
      settings: env.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(env.root, "no-ui"),
      settingsRepo: env.paths.settingsRepo,
    });
    const edit = async (id: string, body: unknown, project = "app") => {
      const res = await app.request(`/api/cards/${project}/${id}/edit`, {
        method: "POST",
        body: typeof body === "string" ? body : JSON.stringify(body),
        headers: { "content-type": "application/json" },
      });
      return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: string } };
    };
    const card = (id: string) => env.backend.cards.get(`app/${id}`);
    const snapshot = () => structuredClone({ cards: [...env.backend.cards], comments: env.backend.comments });
    return { ...env, head, say, headHeard, events, app, edit, card, snapshot };
  }

  it("updates a backlog card's title, description and lane, with only a passkey session's tap", async () => {
    const t = await editable();
    const res = await t.edit("APP-2", { title: "Better idea", description: "More.", lane: "long-term" });
    expect(res).toEqual({ status: 200, body: { ok: true } });
    expect(t.card("APP-2")).toMatchObject({
      title: "Better idea",
      description: "More.",
      backlog: "long-term",
      status: "backlog",
    });
    expect(t.backend.comments).toEqual([
      { card: "APP-2", body: "edited by the user: title, description, lane" },
    ]);
  });

  it("updates a Ready card's title, description, token budget and critical priority", async () => {
    const t = await editable();
    const changes = { title: "Sharper", description: "Why.", tokenBudget: 5000, priorityCritical: true };
    expect((await t.edit("APP-1", changes)).status).toBe(200);
    expect(t.card("APP-1")).toMatchObject({ ...changes, status: "ready", acceptance: ["it works"] });
    expect(t.backend.comments.at(-1)?.body).toBe(
      "edited by the user: title, description, tokenBudget, priorityCritical",
    );
  });

  it("publishes card.updated and tells the head which fields changed", async () => {
    const t = await editable();
    await t.edit("APP-1", { tokenBudget: 5000 });
    expect(t.events).toEqual([{ type: "card.updated", project: "app", cardId: "APP-1", status: "ready" }]);
    await t.heart.chat(t.head.id, "what now?");
    expect(t.headHeard.at(-1)).toContain("The user edited APP-1: tokenBudget.");
  });

  it.each([
    ["lane on a Ready card", "APP-1", { lane: "long-term" }, "lane cannot be edited on a ready card"],
    ["a token budget on a backlog card", "APP-2", { tokenBudget: 5 }, "cannot be edited on a backlog card"],
    ["priority on a backlog card", "APP-2", { priorityCritical: true }, "cannot be edited on a backlog card"],
    ["acceptance", "APP-1", { title: "x", acceptance: ["y"] }, "acceptance"],
    ["the write scope", "APP-1", { writeScope: ["**"] }, "writeScope"],
    ["dependencies", "APP-2", { dependsOn: ["APP-1"] }, "dependsOn"],
    ["an empty title", "APP-1", { title: "  " }, "title"],
    ["a title of several lines", "APP-1", { title: "a\nb" }, "single line"],
    ["a zero token budget", "APP-1", { tokenBudget: 0 }, "tokenBudget"],
    ["a negative token budget", "APP-1", { tokenBudget: -1 }, "tokenBudget"],
    [
      "acceptance smuggled in a description",
      "APP-1",
      { description: "## Acceptance criteria\n- no" },
      "headings",
    ],
    ["no field at all", "APP-1", {}, "at least one field"],
    ["a body that is not JSON", "APP-1", "{", "JSON"],
    ["an unknown card", "APP-99", { title: "x" }, "app has no card APP-99"],
  ])("rejects %s and changes nothing", async (_name, id, body, error) => {
    const t = await editable();
    const before = t.snapshot();
    const res = await t.edit(id, body);
    expect(res.status).toBe(400);
    expect(res.body.error).toContain(`cannot edit app/${id}: `);
    expect(res.body.error).toContain(error);
    expect(t.snapshot()).toEqual(before);
    expect(t.events).toEqual([]);
  });

  it("rejects an unknown project", async () => {
    const t = await editable();
    const res = await t.edit("APP-1", { title: "x" }, "nope");
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("cannot edit nope/APP-1: ");
  });

  it("rejects a card that started running, and changes nothing", async () => {
    const t = await editable();
    await t.heart.command("app", "bite", "APP-1");
    // Launched, but possibly still Ready on the board.
    const early = await t.edit("APP-1", { title: "x" });
    expect(early.status).toBe(400);
    expect(early.body.error).toContain("APP-1 is running");
    await until(() => t.card("APP-1")?.status === "needs_decision");
    const late = await t.edit("APP-1", { title: "x" });
    expect(late.status).toBe(400);
    expect(late.body.error).toContain("APP-1 is needs_decision: only backlog and Ready cards can be edited");
    expect(t.card("APP-1")?.title).toBe("Card APP-1");
    expect(t.backend.comments.some((c) => c.body.startsWith("edited by the user"))).toBe(false);
  });

  it("does not start a card while its edit is being saved", async () => {
    const t = await editable();
    const update = t.backend.updateCard.bind(t.backend);
    let reply = "";
    t.backend.updateCard = async (project, card) => {
      reply = await t.heart.command("app", "bite", "APP-1");
      await update(project, card);
    };
    expect((await t.edit("APP-1", { title: "x" })).status).toBe(200);
    expect(reply).toContain("APP-1 is being edited");
    expect(t.heart.runningCards()).toEqual([]);
  });

  it("renames a retried card", async () => {
    const t = await editable();
    t.db.kvSet("retry:app/APP-1", JSON.stringify({ reason: "again", blocked: "ci", found: true }));
    expect((await t.edit("APP-1", { title: "Renamed" })).status).toBe(200);
    expect((await t.card("APP-1"))?.title).toBe("Renamed");
  });
});

describe("audit instead of approval (ADR 0026)", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
  const idea = (id: string) => ({
    id,
    title: `Idea ${id}`,
    repo: "web",
    type: "feat",
    description: `What ${id} is about.`,
    backlog: "near-term",
  });
  const fields = {
    writeScope: ["src/**"],
    acceptance: ["it works"],
    tokenBudget: 400000,
    risk: "medium",
    skills: ["implement-card"],
  };

  function planningHead() {
    const heard: string[] = [];
    let next = "ok";
    const env = setup({
      respond: (_opts, text) => {
        heard.push(text);
        const answer = next;
        next = "ok";
        return answer;
      },
    });
    const head = env.heart.head("app");
    const say = async (action: unknown) => {
      next = block(action);
      await env.heart.chat(head.id, "do it");
    };
    const create = (...cards: unknown[]) => say({ action: "create_cards", cards });
    const nextTurn = async () => {
      await env.heart.chat(head.id, "and then?");
      return heard.at(-1) ?? "";
    };
    const ids = () => [...env.backend.cards.values()].map((c) => c.id);
    const card = (id: string) => env.backend.cards.get(`app/${id}`);
    const project = env.heart.projects.get("app");
    return { ...env, head, say, create, nextTurn, ids, card, project };
  }

  it("creates Ready cards at once, without a pending tap, and records each one for undo", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"), newCard("APP-2", { dependsOn: ["APP-1"] }), idea("APP-3"));
    expect(t.heart.listPendingActions()).toEqual([]);
    expect(t.ids()).toEqual(["APP-1", "APP-2", "APP-3"]);
    expect(t.card("APP-1")?.status).toBe("ready");
    const log = t.heart.undoLog.list("app");
    expect(log.map((e) => [e.id, e.card, e.action, e.undoable])).toEqual([
      ["U-1", "APP-1", "create_cards", true],
      ["U-2", "APP-2", "create_cards", true],
    ]);
    expect(log[0]?.summary).toContain('APP-1 "Card APP-1": risk low');
    expect(await t.nextTurn()).toContain(
      "- Created 3 card(s): APP-1 (#1), APP-2 (#2), APP-3 (#3, backlog near-term)",
    );
  });

  it("warns the head about named cards that do not exist, but not about the ones being created", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"), newCard("APP-2", { dependsOn: ["APP-1", "APP-9"] }));
    expect(chatSays(t.heart, t.head.id, "⚠ Not cards of this project: APP-9.")).toBe(true);
    expect(chatSays(t.heart, t.head.id, "Not cards of this project: APP-1")).toBe(false);
  });

  it("undoes a created card that has not started by cancelling it", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    const entry = await t.heart.undo("U-1");
    expect(t.card("APP-1")?.status).toBe("cancelled");
    expect(entry.undoNote).toBe("APP-1 was cancelled.");
    expect(t.heart.undoLog.list("app", true)).toEqual([]);
    await expect(t.heart.undo("U-1")).rejects.toThrow("already undone");
    expect(await t.nextTurn()).toContain("The user undid U-1");
  });

  it("cancels a created card that already started, saying its work stays on its branch", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    await t.backend.setStatus(t.project, t.card("APP-1") as Card, "in_progress");
    const entry = await t.heart.undo("U-1");
    expect(t.card("APP-1")?.status).toBe("cancelled");
    expect(entry.undoNote).toContain("its work stays on its branch");
  });

  it("returns an unstarted promoted card to its backlog lane with its previous issue body", async () => {
    const t = planningHead();
    await t.create(idea("APP-1"));
    const before = t.card("APP-1") as Card;
    await t.say({ action: "promote_card", card: "APP-1", fields });
    expect(t.card("APP-1")?.status).toBe("ready");
    const updated: Card[] = [];
    const update = t.backend.updateCard.bind(t.backend);
    t.backend.updateCard = async (project, card) => {
      updated.push(card);
      return update(project, card);
    };
    const [entry] = t.heart.undoLog.list("app");
    await t.heart.undo(entry?.id ?? "");
    expect(t.card("APP-1")).toMatchObject({
      status: "backlog",
      backlog: "near-term",
      description: before.description,
      writeScope: [],
      acceptance: [],
    });
    expect(updated.at(-1)).toMatchObject({ status: "backlog", acceptance: [], writeScope: [] });
  });

  it("cancels a promoted card that already started", async () => {
    const t = planningHead();
    await t.create(idea("APP-1"));
    await t.say({ action: "promote_card", card: "APP-1", fields });
    await t.backend.setStatus(t.project, t.card("APP-1") as Card, "blocked");
    const [entry] = t.heart.undoLog.list("app");
    await t.heart.undo(entry?.id ?? "");
    expect(t.card("APP-1")?.status).toBe("cancelled");
  });

  it("closes an unfinished card as done when its commit is on the default branch", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    const commit = git(t.code, "rev-parse", "main").trim();
    await t.say({
      action: "close_card",
      card: "APP-1",
      commit: commit.slice(0, 10),
      reason: "landed in #12",
    });
    expect(t.heart.listPendingActions()).toEqual([]);
    expect(t.card("APP-1")?.status).toBe("done");
    expect(t.backend.comments.at(-1)?.body).toContain(commit);
    expect(t.backend.comments.at(-1)?.body).toContain("landed in #12");
    const digest = await t.heart.digestOf("app");
    const entry = t.heart.undoLog.list("app").find((e) => e.action === "close_card");
    expect(digest.items.find((i) => i.ref === entry?.id)?.verbs).toContain("undo");
    expect(digest.items.filter((i) => i.kind === "merged")).toEqual([]);

    await t.heart.undo(entry?.id ?? "");
    expect(t.card("APP-1")?.status).toBe("ready");
  });

  it("reads the default branch from origin, fetching it first", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    const remote = join(t.root, "origin.git");
    git(t.root, "init", "-q", "--bare", "-b", "main", remote);
    git(t.code, "remote", "add", "origin", remote);
    git(t.code, "push", "-q", "origin", "main");
    const other = join(t.root, "other");
    git(t.root, "clone", "-q", remote, other);
    git(other, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "fix", "--allow-empty");
    git(other, "push", "-q", "origin", "main");
    const commit = git(other, "rev-parse", "HEAD").trim();
    await t.say({ action: "close_card", card: "APP-1", commit, reason: "merged by hand" });
    expect(t.card("APP-1")?.status).toBe("done");
  });

  it("rejects closing a card with a commit that is not on the default branch", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    git(t.code, "checkout", "-q", "-b", "side");
    git(t.code, "commit", "-qm", "side work", "--allow-empty");
    const commit = git(t.code, "rev-parse", "HEAD").trim();
    git(t.code, "checkout", "-q", "main");
    await t.say({ action: "close_card", card: "APP-1", commit, reason: "x" });
    expect(
      chatSays(t.heart, t.head.id, `Action close_card failed: commit ${commit} is not on the default branch`),
    ).toBe(true);
    expect(t.card("APP-1")?.status).toBe("ready");
    expect(t.heart.undoLog.list("app").map((e) => e.action)).toEqual(["create_cards"]);
  });

  it("rejects closing a card with a commit its repository does not have", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    await t.say({ action: "close_card", card: "APP-1", commit: "0123456789", reason: "x" });
    expect(chatSays(t.heart, t.head.id, "commit 0123456789 is not on the default branch")).toBe(true);
    expect(t.card("APP-1")?.status).toBe("ready");
  });

  it("restores an updated card's previous fields on GitHub", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    await t.say({
      action: "update_card",
      card: "APP-1",
      reason: "more room",
      changes: { tokenBudget: 900000, acceptance: ["it works", "it is fast"] },
    });
    expect(t.card("APP-1")?.tokenBudget).toBe(900000);
    const entry = t.heart.undoLog.list("app").find((e) => e.action === "update_card");
    await t.heart.undo(entry?.id ?? "");
    expect(t.card("APP-1")).toMatchObject({ tokenBudget: 300000, acceptance: ["it works"], status: "ready" });
    expect(t.backend.comments.at(-1)?.body).toContain("restored this card's previous fields");
  });

  it("brings a cancelled card back when its cancel is undone", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"), idea("APP-2"));
    await t.say({ action: "cancel_card", card: "APP-1", reason: "not needed" });
    await t.say({ action: "cancel_card", card: "APP-2", reason: "not needed" });
    expect(t.card("APP-1")?.status).toBe("cancelled");
    const cancels = t.heart.undoLog.list("app").filter((e) => e.action === "cancel_card");
    await t.heart.undo(cancels[0]?.id ?? "");
    await t.heart.undo(cancels[1]?.id ?? "");
    expect(t.card("APP-1")?.status).toBe("ready");
    expect(t.card("APP-2")?.status).toBe("backlog");
  });

  it("keeps the undo log and the digest across a restart", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    await t.heart.digest.sync("app");
    t.heart.stop();
    const again = new Heart({
      paths: t.paths,
      db: t.db,
      settings: t.settings,
      backend: t.backend,
      adapters: { fake: t.fake },
      update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
    });
    heart = again;
    again.projects.upsert({ slug: "app", name: "App", repos: t.project.repos });
    expect(again.undoLog.list("app").map((e) => e.id)).toEqual(["U-1"]);
    const digest = await again.digestOf("app");
    expect(digest.items.map((i) => [i.kind, i.ref, i.verbs])).toEqual([["action", "U-1", ["undo"]]]);
    await again.undo("U-1");
    expect(t.card("APP-1")?.status).toBe("cancelled");
  });

  it("lists decisions first, then actions, failures and merged cards, and empties as items are acknowledged", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"), newCard("APP-2"), newCard("APP-3"));
    t.heart.decisions.ledger.record({
      project: "app",
      card: "APP-1",
      kind: "database",
      question: "Which database?",
      options: ["sqlite", "postgres"],
      choice: "sqlite",
      rationale: "small",
      sources: [],
      confidence: "medium",
      reversalCost: "low",
      door: "two-way",
      status: "provisional",
      origin: "judge",
    });
    const [, two, three] = [t.card("APP-1"), t.card("APP-2"), t.card("APP-3")] as Card[];
    await t.backend.setStatus(t.project, two as Card, "blocked");
    await t.heart.cards(t.project);
    t.heart.digest.recordMerged("app", three as Card);

    const digest = await t.heart.digestOf("app");
    expect(digest.items.map((i) => i.kind)).toEqual([
      "decision",
      "action",
      "action",
      "action",
      "failure",
      "merged",
    ]);
    expect(digest.items[0]).toMatchObject({
      ref: "D-1",
      verbs: ["accept", "swap"],
      swapOptions: ["postgres"],
    });
    expect(digest.idle.some((l) => l.startsWith("APP-1: app is not eating"))).toBe(true);

    const first = digest.items[0]?.id ?? 0;
    expect(await t.heart.digestAct("app", first, "accept")).toBe("D-1 accepted: sqlite");
    expect(t.heart.decisions.ledger.get("D-1")?.status).toBe("accepted");
    t.heart.acknowledgeDigest("app", [digest.items[1]?.id ?? 0]);
    expect((await t.heart.digestOf("app")).items).toHaveLength(4);
    t.heart.acknowledgeDigest("app", "all");
    expect((await t.heart.digestOf("app")).items).toEqual([]);
    expect(t.heart.digest.stats("app")[0]).toMatchObject({ audited: 1, swapped: 0, vetoRate: 0 });
  });

  it("undoes an action from the digest and serves the digest to the app and the CLI", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    const token = "a".repeat(64);
    const { app } = createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(t.root, "no-ui"),
      settingsRepo: t.paths.settingsRepo,
      cliToken: token,
    });
    const listed = await app.request("/api/projects/app/digest?open=1");
    const digest = (await listed.json()) as { items: Array<{ id: number; ref: string }> };
    const item = digest.items.find((i) => i.ref === "U-1");
    const undone = await app.request(`/api/projects/app/digest/items/${item?.id}/undo`, { method: "POST" });
    expect(undone.status).toBe(200);
    expect(t.card("APP-1")?.status).toBe("cancelled");

    const cli = await app.request("/api/cli/digest", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ project: "app" }),
    });
    const reply = ((await cli.json()) as { reply: string }).reply;
    expect(reply).not.toContain("Actions to undo");
    expect(reply).toContain("Quota: ");
  });

  it("keeps Face ID for a release, a new project and a rescue", async () => {
    const t = planningHead();
    await t.say({ action: "release", version: "v1.0.0", notes: "first" });
    await t.say({ action: "start_rescue", goal: "fix main" });
    expect(t.heart.listPendingActions().map((p) => [p.action.action, p.confirm])).toEqual([
      ["release", "biometric"],
      ["start_rescue", "biometric"],
    ]);
  });
});

describe("interview questions (ADR 0021)", () => {
  const asking = (body: string) => `Some questions.\n\`\`\`boros-questions\n${body}\n\`\`\``;
  const valid = asking(
    JSON.stringify({
      groups: [
        {
          title: "Storage",
          questions: [
            {
              id: "db",
              text: "Which database?",
              options: [{ label: "SQLite" }, { label: "Postgres" }],
              recommended: 0,
              reason: "No extra service.",
            },
          ],
        },
      ],
    }),
  );

  async function ask(answer: string) {
    const heard: string[] = [];
    const t = setup({
      respond: (_opts, text) => {
        heard.push(text);
        return heard.length === 1 ? answer : "ok";
      },
    });
    const published: ReturnType<Heart["sessions"]["messages"]> = [];
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "chat.message") published.push(m.message);
    });
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "plan");
    return { ...t, head, heard, published };
  }

  it("publishes and lists a head's questions without adding combinations", async () => {
    const t = await ask(valid);
    const published = t.published.find((m) => m.role === "assistant");
    expect(published?.questions).toMatchObject([{ title: "Storage" }]);
    expect(published?.questions?.[0]).not.toHaveProperty("combinations");
    const listed = t.heart.sessions.messages(t.head.id).find((m) => m.role === "assistant");
    expect(listed?.questions).toStrictEqual(published?.questions);
    expect(listed?.text).toBe(valid);
  });

  it("adds no field to a message without the block", async () => {
    const t = await ask("Just talking.");
    expect([...t.published, ...t.heart.sessions.messages(t.head.id)].some((m) => "questions" in m)).toBe(
      false,
    );
    await t.heart.chat(t.head.id, "next");
    expect(t.heard.at(-1)).toBe("next");
  });

  it("shows an invalid block as text and tells the head what is wrong with its next input", async () => {
    const t = await ask(asking('{"groups": []}'));
    expect(t.heart.sessions.messages(t.head.id).some((m) => "questions" in m)).toBe(false);
    await t.heart.chat(t.head.id, "next");
    expect(t.heard.at(-1)).toContain("Questions block rejected: groups: ");
    expect(t.heard.at(-1)).toMatch(/next$/);
  });

  it("reports bad JSON in a block", async () => {
    const t = await ask(asking("{"));
    await t.heart.chat(t.head.id, "next");
    expect(t.heard.at(-1)).toContain("Questions block rejected: invalid JSON: ");
  });

  it("passes the user's answer to the head as an ordinary message", async () => {
    const t = await ask(valid);
    const answer = "db: Postgres";
    await t.heart.chat(t.head.id, answer);
    expect(t.heard.at(-1)).toBe(answer);
    const stored = t.heart.sessions.messages(t.head.id).find((m) => m.text === answer);
    expect(stored?.role).toBe("user");
    expect(stored && "questions" in stored).toBe(false);
  });
});

describe("the decision ledger (ADR 0025)", () => {
  const decisionBlock = (extra: Record<string, unknown> = {}) =>
    `Researched.\n\`\`\`boros-decision\n${JSON.stringify({
      kind: "database",
      options: ["sqlite", "postgres"],
      choice: "postgres",
      rationale: "it scales",
      sources: ["https://example.com/postgres"],
      confidence: "medium",
      reversalCost: "high",
      door: "two-way",
      ...extra,
    })}\n\`\`\``;

  /**
   * One card whose fang asks once (the given report), then finishes. Research sessions are the ones with web tools;
   * `research` answers them.
   */
  function ledgerSetup(
    ask: Record<string, unknown>,
    research: (text: string) => string = () => decisionBlock(),
    cards = [newCard("APP-1")],
    extra: { researchTokenCap?: number } = {},
  ) {
    const fangHeard: string[] = [];
    const researchHeard: string[] = [];
    const asked = new Set<string>();
    const env = setup(
      {
        respond: (opts, text) => {
          if (opts.level === "planner")
            return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards })}\n\`\`\``;
          if (opts.allowWebSearch) {
            researchHeard.push(text);
            return research(text);
          }
          if (opts.level === "investigator") return approve;
          fangHeard.push(text);
          if (!asked.has(opts.cwd)) {
            asked.add(opts.cwd);
            return report(String(ask.status ?? "needs_decision"), { lessons: [], ...ask });
          }
          return report("done", { lessons: [] });
        },
        writes: { "src/a.ts": "a\n" },
      },
      undefined,
      extra,
    );
    const statuses: string[] = [];
    env.heart.hub.subscribe("*", (m) => {
      if (m.type === "card.updated") statuses.push(m.status);
    });
    return { ...env, fangHeard, researchHeard, statuses };
  }

  const dbQuestion = {
    question: "Which database?",
    options: ["sqlite", "postgres"],
    recommendation: "sqlite",
    kind: "database",
  };

  it("researches a fang's decision, stores it provisionally and resumes the fang without the user", async () => {
    const env = ledgerSetup(dbQuestion);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(env.statuses).not.toContain("needs_decision");
    const notified = env.heart.notifier.list().map((n) => n.event);
    expect(notified).not.toContain("card.needs_decision");
    expect(notified).not.toContain("card.research_request");
    const [decision] = env.heart.decisions.list("app", "APP-1");
    expect(decision).toMatchObject({
      id: "D-1",
      card: "APP-1",
      kind: "database",
      question: "Which database?",
      options: ["sqlite", "postgres"],
      choice: "postgres",
      rationale: "it scales",
      sources: ["https://example.com/postgres"],
      confidence: "medium",
      reversalCost: "high",
      door: "two-way",
      status: "provisional",
      origin: "research",
    });
    expect(env.fangHeard[1]).toContain("postgres");
    expect(env.fangHeard[1]).toContain("D-1");
  });

  it("runs the research read-only, with the runtime's web tools as its only network", async () => {
    const env = ledgerSetup(dbQuestion);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    const research = env.fake.sessions.find((o) => o.allowWebSearch && o.level !== "planner");
    expect(research?.level).toBe("investigator");
    expect(research?.sandbox.writable).toEqual([]);
    expect(research?.sandbox.allowedDomains).toEqual([]);
    expect(env.heart.sessions.list("app").find((s) => s.kind === "research")?.state).toBe("ended");
  });

  it("answers a research_request the same way", async () => {
    const env = ledgerSetup({ status: "research_request", question: "Which database scales best?" });
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(env.statuses).not.toContain("needs_decision");
    expect(env.heart.notifier.list().map((n) => n.event)).not.toContain("card.research_request");
    expect(env.heart.decisions.list("app", "APP-1")[0]).toMatchObject({
      question: "Which database scales best?",
      choice: "postgres",
    });
  });

  it("records its best answer with low confidence when the research exceeds its token cap", async () => {
    const env = ledgerSetup(dbQuestion, () => decisionBlock({ confidence: "high" }), [newCard("APP-1")], {
      researchTokenCap: 100,
    });
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    expect(env.heart.decisions.list("app", "APP-1")[0]).toMatchObject({
      choice: "postgres",
      confidence: "low",
    });
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
  });

  it("keeps the fang's recommendation with low confidence when a capped research has no answer", async () => {
    const env = ledgerSetup(dbQuestion, () => "still reading", [newCard("APP-1")], { researchTokenCap: 100 });
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    expect(env.researchHeard).toHaveLength(1);
    expect(env.heart.decisions.list("app", "APP-1")[0]).toMatchObject({
      options: ["sqlite", "postgres"],
      choice: "sqlite",
      confidence: "low",
    });
  });

  it("still waits for the user on a one-way door's irreversible final step", async () => {
    const env = ledgerSetup({ ...dbQuestion, irreversible: true });
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await until(() => env.backend.cards.get("app/APP-1")?.status === "needs_decision");
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("needs_decision");
    expect(env.researchHeard).toHaveLength(0);
    // A one-way door's last step is time sensitive (ADR 0026).
    expect(env.heart.notifier.list().map((n) => n.event)).toContain("card.one_way_door");
    env.heart.runner.cancel("app", "APP-1", "test over");
    await env.heart.idle();
  });

  it("makes each decision of a fang's final report a provisional link, posted on the issue only", async () => {
    const env = ledgerSetup(dbQuestion);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    // The default report lists "used X"; it is recorded once although the fang reported it in every round.
    const reported = env.heart.decisions.list("app", "APP-1").filter((d) => d.origin === "report");
    expect(reported).toEqual([
      expect.objectContaining({ question: "used X", choice: "used X", status: "provisional" }),
    ]);
    const posted = env.backend.comments.filter((c) => /### boros decision D-\d+/.test(c.body));
    expect(posted.map((c) => c.card)).toEqual(["APP-1", "APP-1"]);
    expect(git(env.code, "log", "--all", "-p").includes("boros decision")).toBe(false);
  });

  it("accepts a link from the app and the CLI", async () => {
    const env = ledgerSetup(dbQuestion);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    const { app } = createApp({
      heart: env.heart,
      settings: env.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(env.root, "no-ui"),
      settingsRepo: env.paths.settingsRepo,
      cliToken: "a".repeat(64),
    });
    const listed = await app.request("/api/projects/app/decisions?card=APP-1");
    expect(((await listed.json()) as unknown[]).length).toBe(2);
    const accepted = await app.request("/api/decisions/D-1/accept", { method: "POST" });
    expect(await accepted.json()).toMatchObject({ id: "D-1", status: "accepted" });
    const cli = await app.request("/api/cli/decisions/accept", {
      method: "POST",
      headers: { authorization: `Bearer ${"a".repeat(64)}`, "content-type": "application/json" },
      body: JSON.stringify({ id: "D-2" }),
    });
    expect(await cli.json()).toMatchObject({ reply: "D-2 accepted: used X" });
    expect(env.heart.decisions.ledger.get("D-2")?.status).toBe("accepted");
  });

  it("swaps a link: a superseding record, linked both ways, and a near-term backlog card", async () => {
    const env = ledgerSetup(dbQuestion);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    const before = env.heart.decisions.ledger.get("D-1");
    const { app } = createApp({
      heart: env.heart,
      settings: env.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(env.root, "no-ui"),
      settingsRepo: env.paths.settingsRepo,
    });
    const res = await app.request("/api/decisions/D-1/swap", { method: "POST" });
    expect(res.status).toBe(200);
    const old = env.heart.decisions.ledger.get("D-1");
    const replacement = env.heart.decisions.list("app").find((d) => d.supersedes === "D-1");
    expect(replacement).toMatchObject({ choice: "sqlite", origin: "swap", swapCard: "DEC-1" });
    expect(old).toEqual({ ...before, supersededBy: replacement?.id });
    expect(env.backend.cards.get("app/DEC-1")).toMatchObject({ status: "backlog", backlog: "near-term" });
  });

  it("leaves a decision unswapped when its backlog card cannot be created, so the swap can be retried", async () => {
    const env = ledgerSetup(dbQuestion);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    const before = env.heart.decisions.ledger.get("D-1");
    const count = env.heart.decisions.list("app").length;
    const create = env.backend.createCard.bind(env.backend);
    env.backend.createCard = async () => {
      throw new Error("GitHub is down");
    };
    await expect(env.heart.decisions.swap("D-1")).rejects.toThrow(/D-1 was not swapped.*GitHub is down/);
    expect(env.heart.decisions.ledger.get("D-1")).toEqual(before);
    expect(env.heart.decisions.list("app")).toHaveLength(count);
    env.backend.createCard = create;
    const r = await env.heart.decisions.swap("D-1");
    expect(r.replacement).toMatchObject({ supersedes: "D-1", choice: "sqlite", swapCard: r.card.id });
    expect(env.heart.decisions.ledger.get("D-1")?.supersededBy).toBe(r.replacement.id);
  });

  it("refuses to swap to the same choice or a decision already swapped", async () => {
    const env = ledgerSetup(dbQuestion);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    await expect(env.heart.decisions.swap("D-1", "postgres")).rejects.toThrow(/already chose/);
    await env.heart.decisions.swap("D-1");
    await expect(env.heart.decisions.swap("D-1")).rejects.toThrow(/already swapped/);
  });

  it("gives a later research of the same kind the user's swap as a learned preference", async () => {
    const env = ledgerSetup(dbQuestion, () => decisionBlock(), [newCard("APP-1"), newCard("APP-2")]);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
    await env.heart.decisions.swap("D-1");
    await env.heart.command("app", "bite", "APP-2");
    await env.heart.idle();
    expect(env.researchHeard).toHaveLength(2);
    expect(env.researchHeard[0]).not.toContain("Learned preferences");
    expect(env.researchHeard[1]).toContain("Learned preferences");
    expect(env.researchHeard[1]).toContain('rejected "postgres" for "sqlite"');
  });
});

describe("the judge", () => {
  const judgement = (...answers: Array<Record<string, unknown>>) =>
    `Judged.\n\`\`\`boros-judgement\n${JSON.stringify({ answers })}\n\`\`\``;
  const decide = (id: string, choice: string) => ({
    id,
    verdict: "decide",
    choice,
    rationale: "the project keeps storage built in",
    confidence: "high",
    reversalCost: "low",
    door: "two-way",
  });
  const research = `Researched.\n\`\`\`boros-decision\n${JSON.stringify({
    options: ["sqlite", "postgres"],
    choice: "postgres",
    rationale: "it scales",
    confidence: "medium",
    reversalCost: "high",
    door: "two-way",
  })}\n\`\`\``;
  const isJudge = (o: { instructions: string }) => o.instructions.includes("You are the boros judge");
  const dbQuestion = {
    question: "Which database?",
    options: ["sqlite", "postgres"],
    recommendation: "sqlite",
    kind: "database",
  };

  /**
   * A card whose fang asks `asks` times (the given report), then finishes, or reports `blocked` once told to split.
   * `judge` answers the judge's turns; research sessions (web tools) always answer postgres.
   */
  function judgeSetup(ask: Record<string, unknown>, judge: (text: string) => string, asks = 1) {
    const fangHeard: string[] = [];
    const judgeHeard: string[] = [];
    const researchHeard: string[] = [];
    const turns = new Map<string, number>();
    const env = setup({
      respond: (opts, text) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
        if (isJudge(opts)) {
          judgeHeard.push(text);
          return judge(text);
        }
        if (opts.allowWebSearch) {
          researchHeard.push(text);
          return research;
        }
        if (opts.level === "investigator") return approve;
        fangHeard.push(text);
        if (text.includes("split this card")) return report("blocked", { summary: "split: APP-1a, APP-1b" });
        const n = turns.get(opts.cwd) ?? 0;
        turns.set(opts.cwd, n + 1);
        return n < asks ? report("needs_decision", { lessons: [], ...ask }) : report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    const statuses: string[] = [];
    env.heart.hub.subscribe("*", (m) => {
      if (m.type === "card.updated") statuses.push(m.status);
    });
    return { ...env, fangHeard, judgeHeard, researchHeard, statuses };
  }

  async function bite(env: ReturnType<typeof judgeSetup>) {
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
  }

  it("decides a fang's question from the question and the card only, and the fang continues", async () => {
    const env = judgeSetup(dbQuestion, () => judgement(decide("q", "sqlite")));
    await bite(env);
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(env.statuses).not.toContain("needs_decision");
    expect(env.researchHeard).toHaveLength(0);
    expect(env.heart.decisions.list("app", "APP-1")[0]).toMatchObject({
      id: "D-1",
      question: "Which database?",
      options: ["sqlite", "postgres"],
      choice: "sqlite",
      origin: "judge",
      status: "provisional",
    });
    expect(env.fangHeard[1]).toContain("D-1");
    const [prompt] = env.judgeHeard;
    expect(prompt).toContain("Which database?");
    expect(prompt).toContain("Card APP-1");
    expect(prompt).toContain("it works");
    // Never the fang's transcript: its report text and its brief stay out.
    expect(prompt).not.toContain("Working on it.");
    expect(prompt).not.toContain("implement-card");
  });

  it("gives the inspector to heads, the judge and rescue, and never to fangs or reviewers (ADR 0049)", async () => {
    const inspected: string[][] = [];
    const env = setup({
      inspect: (opts, text) =>
        opts.level === "planner" && text.endsWith("Which cards are there?")
          ? [{ tool: "inspect_card", input: { id: "APP-1" } }]
          : undefined,
      respond: (opts, text, _turn, outputs) => {
        if (opts.level === "planner") {
          if (outputs && outputs.length > 0) inspected.push(outputs);
          return text.endsWith("plan")
            ? `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``
            : "Noted.";
        }
        if (isJudge(opts)) return judgement(decide("q", "sqlite"));
        if (opts.level === "investigator") return approve;
        return text.includes("Which database?") || text.includes("D-1")
          ? report("done", { lessons: [] })
          : report("needs_decision", { lessons: [], ...dbQuestion });
      },
      writes: { "src/a.ts": "a\n" },
    });
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
    const rescue = await env.heart.startRescue("app", "pnpm fails in every card");
    const head = env.heart.head("app");
    await env.heart.chat(head.id, "Which cards are there?");

    const names = (o: { inspector?: Array<{ name: string }> }) => o.inspector?.map((t) => t.name) ?? [];
    const all = ["inspect_cards", "inspect_card", "inspect_session_messages", "inspect_card_sessions"];
    const heads = env.fake.sessions.filter((o) => o.level === "planner");
    const judges = env.fake.sessions.filter(isJudge);
    const rescues = env.fake.sessions.filter((o) => o.cwd === rescue.worktree);
    const fangs = env.fake.sessions.filter((o) => o.level === "executor" && o.cwd !== rescue.worktree);
    const chews = env.fake.sessions.filter((o) => o.level === "investigator" && !isJudge(o));
    for (const group of [heads, judges, rescues, fangs, chews]) expect(group.length).toBeGreaterThan(0);
    for (const o of [...heads, ...judges, ...rescues]) expect(names(o)).toEqual(expect.arrayContaining(all));
    for (const o of [...fangs, ...chews]) expect(o.inspector).toBeUndefined();

    // The head's call reached the heart's card cache and the answer reached the head.
    expect(env.fake.inspections.at(-1)).toMatchObject({ tool: "inspect_card", input: { id: "APP-1" } });
    expect(JSON.parse(inspected.at(-1)?.[0] ?? "{}")).toMatchObject({
      id: "APP-1",
      status: "done",
      attempts: 1,
    });
  });

  it("runs read-only, without network, on the model set for its role", async () => {
    const env = judgeSetup(dbQuestion, () => judgement(decide("q", "sqlite")));
    env.settings.update({ roles: { judge: [{ runtime: "fake", tier: "fast" }] } });
    await bite(env);
    const opts = env.fake.sessions.find(isJudge);
    expect(opts?.level).toBe("investigator");
    expect(opts?.allowWebSearch).toBe(false);
    expect(opts?.sandbox.writable).toEqual([]);
    const session = env.heart.sessions.list("app").find((s) => s.kind === "judge");
    expect(session).toMatchObject({ role: "judge", tier: "fast", state: "ended" });
  });

  it("starts a research session when the judge asks for one", async () => {
    const env = judgeSetup(dbQuestion, () =>
      judgement({ id: "q", verdict: "research", why: "needs sources" }),
    );
    await bite(env);
    expect(env.researchHeard).toHaveLength(1);
    expect(env.heart.decisions.list("app", "APP-1")[0]).toMatchObject({
      choice: "postgres",
      origin: "research",
    });
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
  });

  it("leaves only an irreducible question to the user", async () => {
    const env = judgeSetup(dbQuestion, () =>
      judgement({ id: "q", verdict: "user", why: "drops production data" }),
    );
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await until(() => env.backend.cards.get("app/APP-1")?.status === "needs_decision");
    expect(env.heart.notifier.list().map((n) => n.event)).toContain("card.needs_decision");
    expect(env.heart.decisions.list("app", "APP-1")).toHaveLength(0);
    env.heart.runner.cancel("app", "APP-1", "test over");
    await env.heart.idle();
  });

  it("never approves an irreducible action, whatever the judge says", async () => {
    const env = judgeSetup(
      { question: "Publish version 2.0 to npm?", options: ["yes", "no"], recommendation: "yes" },
      () => judgement(decide("q", "yes")),
    );
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await until(() => env.backend.cards.get("app/APP-1")?.status === "needs_decision");
    expect(env.judgeHeard).toHaveLength(0);
    expect(env.heart.decisions.list("app", "APP-1")).toHaveLength(0);
    env.heart.runner.cancel("app", "APP-1", "test over");
    await env.heart.idle();
  });

  it("switches a card denied 3 times in a row to research, then to a split proposal, without waiting", async () => {
    const env = judgeSetup(
      { question: "May I change the public API?", options: ["yes", "no"] },
      () => judgement({ id: "q", verdict: "deny", why: "the card keeps the contract" }),
      10,
    );
    await bite(env);
    expect(env.judgeHeard).toHaveLength(6);
    expect(env.researchHeard).toHaveLength(1);
    expect(env.fangHeard[1]).toContain("denied your request");
    expect(env.fangHeard.at(-1)).toContain("split this card");
    expect(env.statuses).not.toContain("needs_decision");
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("blocked");
  });

  it("lists each judge decision of the card in its pull request with its link id", async () => {
    const env = judgeSetup(dbQuestion, () => judgement(decide("q", "sqlite")));
    const bodies: string[] = [];
    const open = env.backend.openPullRequest.bind(env.backend);
    Object.assign(env.backend, {
      openPullRequest: async (...args: Parameters<CardsBackend["openPullRequest"]>) => {
        bodies.push(args[5]);
        return open(args[0], args[1], args[2]);
      },
    });
    await bite(env);
    expect(bodies[0]).toContain("### Assumptions");
    expect(bodies[0]).toMatch(
      /- D-1 \(provisional, judge, confidence high\): sqlite — for: Which database\?/,
    );
    expect(bodies[0]).toMatch(/- D-2 \(provisional, report/);
  });

  describe("in a head chat", () => {
    const questions = (...qs: Array<{ id: string; text: string; options: string[] }>) =>
      `Some questions.\n\`\`\`boros-questions\n${JSON.stringify({
        groups: [
          {
            title: "Storage",
            questions: qs.map((q) => ({
              ...q,
              options: q.options.map((label) => ({ label })),
              recommended: 0,
              reason: "simplest",
            })),
          },
        ],
      })}\n\`\`\``;
    const db = { id: "db", text: "Which database?", options: ["SQLite", "Postgres"] };

    function chatSetup(asked: string, judge: (text: string) => string) {
      const headHeard: string[] = [];
      const judgeHeard: string[] = [];
      const env = setup({
        respond: (opts, text) => {
          if (isJudge(opts)) {
            judgeHeard.push(text);
            return judge(text);
          }
          headHeard.push(text);
          return headHeard.length === 1 ? asked : "Thanks, planning now.";
        },
      });
      const head = env.heart.head("app");
      return { ...env, head, headHeard, judgeHeard };
    }

    it("is manual when the user starts it: the questions wait for the user", async () => {
      const env = chatSetup(questions(db), () => judgement(decide("db", "Postgres")));
      expect(env.heart.sessions.get(env.head.id)?.chatMode).toBe("manual");
      await env.heart.chat(env.head.id, "plan");
      expect(env.judgeHeard).toHaveLength(0);
      expect(env.headHeard).toHaveLength(1);
    });

    it("in autonomous mode, the judge answers every question as the user would and nobody asks the user", async () => {
      const env = chatSetup(
        questions(db, { id: "cache", text: "Which cache?", options: ["none", "redis"] }),
        (text) =>
          text.includes("Which database?")
            ? judgement(decide("db", "Postgres"), { id: "cache", verdict: "research", why: "needs sources" })
            : "",
      );
      const { app } = createApp({
        heart: env.heart,
        settings: env.settings,
        passkeys: { valid: () => true, elevated: () => false } as never,
        uiDist: join(env.root, "no-ui"),
        settingsRepo: env.paths.settingsRepo,
      });
      const res = await app.request(`/api/sessions/${env.head.id}/mode`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "autonomous" }),
      });
      expect(await res.json()).toMatchObject({ id: env.head.id, chatMode: "autonomous" });
      await env.heart.chat(env.head.id, "plan");
      expect(env.judgeHeard).toHaveLength(1);
      // The research session is the fake session with web tools that is not the head: it answers with an echo,
      // so its fallback keeps the head's recommendation.
      expect(env.headHeard.at(-1)).toMatch(/Which database\?: Postgres\nWhich cache\?: none$/);
      const decisions = env.heart.decisions.list("app", "interview");
      expect(decisions.map((d) => [d.choice, d.origin, d.status])).toEqual([
        ["Postgres", "judge", "provisional"],
        ["none", "research", "provisional"],
      ]);
      expect(env.heart.notifier.list().map((n) => n.event)).not.toContain("head.question");
    });

    it("follows a mode switched in the chat for the next questions block", async () => {
      const env = chatSetup(questions(db), () => judgement(decide("db", "Postgres")));
      env.heart.setChatMode(env.head.id, "autonomous");
      env.heart.setChatMode(env.head.id, "manual");
      await env.heart.chat(env.head.id, "plan");
      expect(env.judgeHeard).toHaveLength(0);
      expect(env.headHeard).toHaveLength(1);
    });

    it("keeps an irreducible question for the user and answers the rest", async () => {
      const env = chatSetup(
        questions(db, { id: "key", text: "Provide the production API key now?", options: ["yes", "later"] }),
        () => judgement(decide("db", "SQLite"), decide("key", "yes")),
      );
      env.heart.setChatMode(env.head.id, "autonomous");
      await env.heart.chat(env.head.id, "plan");
      expect(env.judgeHeard[0]).not.toContain("API key");
      expect(env.headHeard.at(-1)).toContain("Which database?: SQLite");
      expect(env.headHeard.at(-1)).not.toContain("API key?: yes");
      expect(env.heart.decisions.list("app", "interview").map((d) => d.choice)).toEqual(["SQLite"]);
      expect(env.heart.notifier.list().map((n) => n.event)).toContain("head.question");
    });
  });
});

describe("several head chats per project (ADR 0027)", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
  const create = (id: string) => block({ action: "create_cards", cards: [newCard(id)] });

  /** A head that does what the message ends with: "make APP-n" creates that card, "release" asks for a release. */
  function heads() {
    const instructions: string[] = [];
    const env = setup({
      respond: (opts, text) => {
        if (opts.level !== "planner") return "ok";
        instructions.push(opts.instructions);
        const make = /make (APP-\d+)$/.exec(text);
        if (make) return create(make[1] as string);
        if (text.endsWith("release")) return block({ action: "release", version: "v1.0.0", notes: "n" });
        return "ok";
      },
    });
    const backlogCard = (id: string) =>
      env.backend.cards.set(
        `app/${id}`,
        Card.parse({
          ...newCard(id),
          project: "app",
          status: "backlog",
          backlog: "near-term",
          writeScope: [],
          acceptance: [],
          createdAt: "2026-01-01T00:00:00Z",
        }),
      );
    return { ...env, instructions, backlogCard };
  }

  it("keeps several open chats, each with its own history, mode and model", async () => {
    const t = heads();
    const boros = t.heart.head("app");
    const a = t.heart.createChat("app");
    const b = t.heart.createChat("app");
    await t.heart.chat(a.id, "about login");
    t.heart.setChatMode(b.id, "autonomous");
    t.heart.switchModel(a.id, "fake", "standard");

    const open = t.heart.sessions.chats.open("app").map((c) => c.sessionId);
    expect(open).toEqual([boros.id, a.id, b.id]);
    expect(t.heart.sessions.messages(b.id).some((m) => m.text === "about login")).toBe(false);
    expect(t.heart.sessions.get(a.id)?.tier).toBe("standard");
    expect(t.heart.sessions.get(b.id)?.tier).toBe("reasoning");
    expect(t.heart.sessions.get(b.id)?.chatMode).toBe("autonomous");
    expect(t.heart.sessions.get(boros.id)?.chatMode).toBe("manual");
    expect(t.heart.head(null).id).toBe(t.heart.head(null).id);
  });

  it("creates both cards when two chats race for one id, each hearing only its own result", async () => {
    const t = heads();
    const a = t.heart.createChat("app");
    const b = t.heart.createChat("app");
    await Promise.all([t.heart.chat(a.id, "make APP-1"), t.heart.chat(b.id, "make APP-1")]);

    const first = [a, b].filter((c) => chatSays(t.heart, c.id, "Created 1 card(s): APP-1 (#1)"));
    const second = [a, b].filter((c) => chatSays(t.heart, c.id, "Created 1 card(s): APP-2 (you sent APP-1"));
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first[0]?.id).not.toBe(second[0]?.id);
    expect(t.backend.cards.get("app/APP-2")?.status).toBe("ready");
    expect(chatSays(t.heart, t.heart.head("app").id, "APP-1")).toBe(false);
  });

  it("shows a pending confirmation and its outcome in the chat whose head sent it", async () => {
    const t = heads();
    const a = t.heart.createChat("app");
    const b = t.heart.createChat("app");
    const shown: Array<{ sessionId: string; text: string }> = [];
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "chat.message") shown.push({ sessionId: m.message.sessionId, text: m.message.text });
    });
    await t.heart.chat(a.id, "release");
    const [pending] = t.heart.listPendingActions();
    expect(pending?.sessionId).toBe(a.id);
    const waiting = shown.filter((m) => m.text.includes("needs your confirmation"));
    expect(waiting.map((m) => m.sessionId)).toEqual([a.id]);

    t.heart.rejectAction(pending?.id ?? "");
    expect(chatSays(t.heart, a.id, "The user rejected")).toBe(true);
    expect(chatSays(t.heart, b.id, "The user rejected")).toBe(false);
  });

  it("sends project-wide events to the current Boros Head, which a new one replaces", async () => {
    const t = heads();
    t.backlogCard("APP-2");
    const first = t.heart.head("app");
    const free = t.heart.createChat("app");
    await t.heart.editCard("app", "APP-2", { title: "Renamed" });
    expect(chatSays(t.heart, first.id, "The user edited APP-2")).toBe(true);
    expect(chatSays(t.heart, free.id, "The user edited APP-2")).toBe(false);

    const second = t.heart.newBorosHead("app");
    expect(second.id).not.toBe(first.id);
    expect(t.heart.sessions.get(first.id)?.chat?.archivedAt).not.toBeNull();
    expect(t.heart.sessions.chats.open("app").map((c) => c.sessionId)).not.toContain(first.id);
    await t.heart.editCard("app", "APP-2", { title: "Again" });
    expect(chatSays(t.heart, second.id, "The user edited APP-2")).toBe(true);
    expect(t.heart.head("app").id).toBe(second.id);
  });

  it("reseeds a chat's head from its own messages after a restart", async () => {
    const t = heads();
    const a = t.heart.createChat("app");
    const b = t.heart.createChat("app");
    await t.heart.chat(a.id, "remember pineapple");
    await t.heart.chat(b.id, "remember mango");
    // A restart leaves the history and no running head.
    t.heart.sessions.end(a.id);
    t.heart.sessions.end(b.id);
    t.instructions.length = 0;

    await t.heart.chat(a.id, "what did I say?");
    const seed = t.instructions.at(-1) ?? "";
    expect(seed).toContain("remember pineapple");
    expect(seed).not.toContain("mango");
    expect(t.heart.sessions.isLive(a.id)).toBe(true);
    expect(t.heart.sessions.isLive(b.id)).toBe(false);
    expect(t.heart.sessions.get(a.id)?.state).not.toBe("ended");
  });

  it("opens a card's chat titled with the card, and the same chat again", async () => {
    const t = heads();
    t.backlogCard("APP-1");
    const first = await t.heart.openCardChat("app", "APP-1", "lick APP-1: Card APP-1");
    expect(first.created).toBe(true);
    expect(first.session.title).toBe("APP-1 · Card APP-1");
    expect(first.session.chat).toMatchObject({ kind: "card", cardId: "APP-1" });
    await until(() => chatSays(t.heart, first.session.id, "lick APP-1"));

    const before = t.heart.sessions.list("app").length;
    const again = await t.heart.openCardChat("app", "APP-1", "lick APP-1: Card APP-1");
    expect(again.created).toBe(false);
    expect(again.session.id).toBe(first.session.id);
    expect(t.heart.sessions.list("app")).toHaveLength(before);
  });

  it("takes a card's chat out of the sidebar when the card is done, and keeps it readable", async () => {
    const t = heads();
    t.backlogCard("APP-1");
    const { session } = await t.heart.openCardChat("app", "APP-1", "lick APP-1");
    await until(() => chatSays(t.heart, session.id, "lick APP-1"));
    const card = t.backend.cards.get("app/APP-1") as Card;
    t.backend.cards.set("app/APP-1", { ...card, status: "done" });
    await t.heart.cards(t.heart.projects.get("app"));

    expect(t.heart.sessions.chats.open("app").map((c) => c.sessionId)).not.toContain(session.id);
    expect(t.heart.sessions.get(session.id)?.chat?.archivedAt).not.toBeNull();
    expect(chatSays(t.heart, session.id, "lick APP-1")).toBe(true);
    await expect(t.heart.chat(session.id, "more")).rejects.toThrow("archived");
  });

  it("titles a new chat from its first message and never renames it after the user did", async () => {
    const t = heads();
    const chat = t.heart.createChat("app");
    expect(chat.title).toBe("New chat");
    await t.heart.chat(chat.id, "Plan the billing   rewrite");
    expect(t.heart.sessions.get(chat.id)?.title).toBe("Plan the billing rewrite");

    const other = t.heart.createChat("app");
    t.heart.renameChat(other.id, "Mine");
    await t.heart.chat(other.id, "first words");
    await t.heart.chat(other.id, "more words");
    expect(t.heart.sessions.get(other.id)?.title).toBe("Mine");

    const untouched = t.heart.createChat("app");
    await t.heart.chat(untouched.id, "one");
    await t.heart.chat(untouched.id, "two");
    expect(t.heart.sessions.get(untouched.id)?.title).toBe("one");
  });

  it("refuses a model switch on an archived chat and keeps the current Boros Head", async () => {
    const t = heads();
    const first = t.heart.head("app");
    const second = t.heart.newBorosHead("app");
    expect(() => t.heart.switchModel(first.id, "fake", "standard")).toThrow("archived");
    expect(t.heart.sessions.isLive(first.id)).toBe(false);
    expect(t.heart.head("app").id).toBe(second.id);
    const chat = t.heart.createChat("app");
    t.heart.archiveChat(chat.id);
    expect(() => t.heart.switchModel(chat.id, "fake", "standard")).toThrow("archived");
  });

  it("archives a chat only when asked, and it stays readable", async () => {
    const t = heads();
    const chat = t.heart.createChat("app");
    await t.heart.chat(chat.id, "hello");
    t.heart.archiveChat(chat.id);
    expect(t.heart.sessions.chats.open("app").map((c) => c.sessionId)).not.toContain(chat.id);
    expect(chatSays(t.heart, chat.id, "hello")).toBe(true);
  });

  it("lists each open chat with the card or subject it shapes in the project's status files", async () => {
    const t = heads();
    t.backlogCard("APP-1");
    await t.heart.openCardChat("app", "APP-1");
    const free = t.heart.createChat("app", "Pricing ideas");
    await t.heart.status.write(t.heart.projects.get("app"));
    const file = readFileSync(join(t.heart.status.dir("app"), "chats.md"), "utf8");
    expect(file).toContain("APP-1 · Card APP-1");
    expect(file).toContain("shaping card APP-1");
    expect(file).toContain(`Pricing ideas (free chat ${free.id}) — shaping subject: Pricing ideas`);
  });

  it("links a card's chat and review in its details", async () => {
    const t = heads();
    t.backlogCard("APP-1");
    const { session } = await t.heart.openCardChat("app", "APP-1");
    const details = await t.heart.status.details("app", "APP-1");
    expect(details?.chat).toBe(session.id);
    expect(details?.review).toBeNull();
  });
});

describe("the machine (principles 7 and 9)", () => {
  const done = (opts: { level: string }) => (opts.level === "investigator" ? approve : report("done"));
  const stored = (id: string) =>
    Card.parse({ ...newCard(id), project: "app", status: "ready", createdAt: "2026-12-06T00:00:00Z" });

  function withBoros(env: ReturnType<typeof setup>) {
    env.heart.projects.upsert({
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: env.paths.repo, github: "me/boros" }],
    });
  }

  function diskFull(): Error {
    const e = Object.assign(
      new Error("ENOSPC: no space left on device, open '/Users/x/.boros/transcripts/02d.jsonl'"),
      { code: "ENOSPC" },
    );
    e.stack = `Error: ENOSPC\n    at writeFileSync (node:fs:1:1)\n    at Transcripts.append (${join(import.meta.dirname, "transcripts/store.ts")}:10:5)`;
    return e;
  }

  it("files no FIX card for an environment error and warns once per code per hour", async () => {
    const env = setup({ respond: done });
    withBoros(env);
    await env.heart.reportProblem(diskFull(), "UI-26");
    await env.heart.reportProblem(diskFull(), "UI-26");
    await env.heart.reportProblem(
      Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
      "chat",
    );
    expect([...env.backend.cards.values()].filter((c) => c.id.startsWith("FIX-"))).toEqual([]);
    const events = env.heart.notifier.list().map((n) => n.event);
    expect(events.filter((e) => e === "machine.problem")).toHaveLength(2);
    expect(events).not.toContain("heart.problem");
  });

  it("warns again about the same environment error after an hour", async () => {
    let now = new Date("2026-12-06T10:00:00Z");
    const env = setup({ respond: done }, undefined, { now: () => now });
    await env.heart.reportProblem(diskFull(), "UI-26");
    now = new Date("2026-12-06T10:59:00Z");
    await env.heart.reportProblem(diskFull(), "UI-26");
    now = new Date("2026-12-06T11:01:00Z");
    await env.heart.reportProblem(diskFull(), "UI-26");
    const sent = env.heart.notifier.list().filter((n) => n.event === "machine.problem");
    expect(sent).toHaveLength(2);
  });

  it("starts no card while the disk is low, and says why in the status and the digest", async () => {
    const env = setup({ respond: done }, undefined, { freeDiskGb: 2 });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(project, stored("APP-1"));
    expect(await env.heart.command("app", "eat")).toContain("disk 2.0 GB free, under 5 GB");
    await env.heart.idle();
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("ready");
    expect(await env.heart.command("app", "rattle")).toContain(
      "Machine: no new card starts while the disk 2.0 GB free, under 5 GB",
    );
    await env.heart.status.write(project);
    expect(readFileSync(join(env.heart.status.dir("app"), "cards.md"), "utf8")).toContain("disk 2.0 GB free");
    const digest = await env.heart.digest.view("app");
    expect(digest.idle).toContain("APP-1: no new card starts while the disk 2.0 GB free, under 5 GB");
    expect(env.heart.notifier.list().map((n) => n.event)).toContain("disk.low");
  });

  it("removes the temporary folder a card's sessions got from the runtime when the card ends", async () => {
    const agentTemp = tempDir("agent-temp");
    const env = setup({ respond: done, writes: { "src/a.ts": "a\n" } }, undefined, {
      agentTempDirs: [agentTemp],
    });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(project, stored("APP-1"));
    const mine = join(agentTemp, cwdFolderName(join(env.paths.worktrees, "app", "APP-1")));
    const other = join(agentTemp, cwdFolderName(join(env.paths.worktrees, "app", "APP-10")));
    mkdirSync(join(mine, "session", "tasks"), { recursive: true });
    mkdirSync(other, { recursive: true });
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(existsSync(mine)).toBe(false);
    expect(existsSync(other)).toBe(true);
  });

  it("gives a card's fang its own TMPDIR under the state folder and removes it when the session ends", async () => {
    const env = setup({ respond: done, writes: { "src/a.ts": "a\n" } });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(project, stored("APP-1"));
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
    const fang = env.fake.sessions.find((s) => s.level === "executor");
    const tmp = fang?.sandbox.env.TMPDIR ?? "";
    expect(tmp.startsWith(realpathSync(join(env.paths.home, "tmp")))).toBe(true);
    expect(fang?.sandbox.writable).toContain(tmp);
    expect(existsSync(tmp)).toBe(false);
  });

  it("removes a done card's leftover worktree when the janitor sweeps, and keeps a blocked card's", async () => {
    const env = setup({ respond: done, writes: { "src/a.ts": "a\n" } });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(project, stored("APP-1"));
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
    const leftover = join(env.paths.worktrees, "app", "APP-1");
    mkdirSync(join(leftover, "node_modules"), { recursive: true });
    await env.backend.createCard(project, Card.parse({ ...stored("APP-2"), status: "blocked" }));
    await env.heart.command("app", "rattle");
    const blocked = join(env.paths.worktrees, "app", "APP-2");
    mkdirSync(blocked, { recursive: true });
    await env.heart.sweepDisk();
    expect(existsSync(leftover)).toBe(false);
    expect(existsSync(blocked)).toBe(true);
  });

  it("removes the temp folders a previous process's sessions left when the janitor sweeps", async () => {
    const env = setup({ respond: done });
    const left = join(env.paths.home, "tmp", "crashed-session");
    mkdirSync(join(left, "pnpm-store"), { recursive: true });
    await env.heart.sweepDisk();
    expect(existsSync(left)).toBe(false);
  });

  it("shows boros's disk footprint by category and the free space in the status and the digest", async () => {
    const env = setup({ respond: done });
    await env.heart.sweepDisk();
    const line =
      /Disk: boros uses .* of its 10 GB budget \(worktrees .*, stores .*, temp .*, transcripts .*, logs .*\); 100\.0 GB free on the machine\./;
    expect(await env.heart.command("app", "rattle")).toMatch(line);
    expect(await env.heart.command(null, "rattle")).toMatch(line);
    const digest = await env.heart.digest.view("app");
    expect(digest.quota.some((q) => line.test(q))).toBe(true);
  });

  it("sends one disk.cleaned notification when the janitor deletes the oldest items over the budget", async () => {
    const env = setup({ respond: done });
    env.settings.update({ disk: { budgetGb: 1 / 1024 ** 2, logMaxMb: 50 } });
    mkdirSync(env.paths.transcripts, { recursive: true });
    writeFileSync(join(env.paths.transcripts, "old.jsonl"), "x".repeat(64 * 1024));
    await env.heart.sweepDisk();
    const sent = env.heart.notifier.list().filter((n) => n.event === "disk.cleaned");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toContain("old.jsonl");
    expect(existsSync(join(env.paths.transcripts, "old.jsonl"))).toBe(false);
  });

  it("pushes a low disk as its own time-sensitive event", async () => {
    const env = setup({ respond: done }, undefined, { freeDiskGb: 2 });
    await env.heart.command("app", "eat");
    await env.heart.idle();
    const sent = env.heart.notifier.list().filter((n) => n.event === "disk.low");
    expect(sent.map((n) => [n.level, n.pushed])).toEqual([["time_sensitive", 1]]);
  });

  it("keeps other machine problems active, not time sensitive", async () => {
    const env = setup({ respond: done });
    await env.heart.reportProblem(
      Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
      "github",
    );
    const sent = env.heart.notifier.list().filter((n) => n.event === "machine.problem");
    expect(sent.map((n) => n.level)).toEqual(["active"]);
  });
});

describe("lick all: an interview queue over the backlog (ADR 0030)", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
  const judged = (...ids: string[]) =>
    `Judged.\n\`\`\`boros-judgement\n${JSON.stringify({
      answers: ids.map((id) => ({
        id,
        verdict: "decide",
        choice: "SQLite",
        rationale: "built in",
        confidence: "high",
        reversalCost: "low",
        door: "two-way",
      })),
    })}\n\`\`\``;
  const asks = (card: string, questions: Array<{ id: string; text: string }>) =>
    `Questions about ${card}.\n\`\`\`boros-questions\n${JSON.stringify({
      groups: [
        {
          title: card,
          questions: questions.map((q) => ({
            ...q,
            options: [{ label: "SQLite" }, { label: "Postgres" }],
            recommended: 0,
            reason: "simplest",
          })),
        },
      ],
    })}\n\`\`\``;
  const isJudge = (o: { instructions: string }) => o.instructions.includes("You are the boros judge");

  /**
   * A project whose heads answer "lick APP-n" as `behaviour` says: "idle" replies and waits, "ask" asks a question the
   * judge answers and then promotes the card, "irreducible" asks a question only the user can answer.
   */
  function lickSetup(behaviour: "idle" | "ask" | "irreducible" = "idle") {
    const licked: string[] = [];
    const env = setup({
      respond: (opts, text) => {
        if (isJudge(opts)) return judged("db");
        if (opts.level !== "planner") return "ok";
        const lick = /lick (APP-\d+): [^\n]*$/.exec(text);
        if (lick) {
          const id = lick[1] as string;
          licked.push(id);
          if (behaviour === "ask") return asks(id, [{ id: "db", text: `Which database for ${id}?` }]);
          if (behaviour === "irreducible")
            return asks(id, [{ id: "key", text: `Provide the production API key for ${id} now?` }]);
          return "Let us talk about it.";
        }
        const answered = /Which database for (APP-\d+)\?: SQLite/.exec(text);
        if (answered)
          return `Summary.\n${block({
            action: "promote_card",
            card: answered[1],
            fields: { risk: "low", writeScope: ["src/**"], acceptance: ["it works"], tokenBudget: 300000 },
          })}`;
        return "ok";
      },
    });
    const backlog = (n: number, extra: Partial<Card> = {}) => {
      const id = `APP-${n}`;
      env.backend.cards.set(
        `app/${id}`,
        Card.parse({
          ...newCard(id),
          project: "app",
          status: "backlog",
          backlog: "near-term",
          writeScope: [],
          acceptance: [],
          description: "Later.",
          createdAt: `2026-01-${String(n).padStart(2, "0")}T00:00:00Z`,
          ...extra,
        }),
      );
    };
    const view = () => env.heart.interviews.view("app");
    const states = () => view()?.entries.map((e) => `${e.card}:${e.state}`) ?? [];
    const openChats = () =>
      env.heart.sessions.chats
        .open("app")
        .filter((c) => c.info.kind === "card")
        .map((c) => c.info.cardId);
    const settle = async () => {
      await env.heart.interviews.idle();
      await new Promise((r) => setTimeout(r, 20));
      await env.heart.interviews.idle();
    };
    return { ...env, licked, backlog, view, states, openChats, settle };
  }

  it("opens the first cards in backlog order as card chats and queues the rest", async () => {
    const t = lickSetup();
    t.settings.update({ interview: { maxParallel: { autonomous: 3 } } });
    for (let n = 1; n <= 10; n++) t.backlog(n);
    // The backlog sequence goes before age.
    t.backlog(9, { description: "Do it first.\n\nOrder 1 of the backlog sequence." });
    t.backlog(7, { description: "Order 2 of the backlog sequence" });

    const reply = await t.heart.command("app", "lick", "all");
    await t.settle();
    expect(reply).toContain("10 near-term backlog card(s), 3 at a time (autonomous)");
    expect(t.openChats()).toEqual(["APP-9", "APP-7", "APP-1"]);
    expect(
      t
        .view()
        ?.entries.filter((e) => e.state === "queued")
        .map((e) => e.card),
    ).toEqual(["APP-2", "APP-3", "APP-4", "APP-5", "APP-6", "APP-8", "APP-10"]);
    await until(() => t.licked.length === 3);
    const chat = t.heart.sessions.chats.forCard("app", "APP-9");
    expect(chatSays(t.heart, chat?.sessionId ?? "", "lick APP-9: Card APP-9")).toBe(true);
    expect(t.heart.sessions.get(chat?.sessionId ?? "")?.chatMode).toBe("autonomous");
  });

  it("opens no next interview while a self-update is due (FIX-46)", async () => {
    const t = lickSetup();
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    t.backlog(1);
    t.backlog(2);
    await t.heart.command("app", "lick", "all");
    await t.settle();
    expect(t.states()).toEqual(["APP-1:open", "APP-2:queued"]);
    // A merge into boros's own checkout makes an update due (never run here: no tick follows).
    t.heart.updater.merged({
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: t.paths.repo, github: "me/boros" }],
    });
    t.heart.interviews.drop("app", "APP-1");
    await t.settle();
    expect(t.states()).toEqual(["APP-2:queued"]);
    expect(t.view()?.held).toBe("boros is updating itself");
  });

  it("queues the near-term lane by default and only the long-term lane when asked", async () => {
    const t = lickSetup();
    t.backlog(1);
    t.backlog(2, { backlog: "long-term" });
    await t.heart.command("app", "lick", "all");
    await t.settle();
    expect(t.states()).toEqual(["APP-1:open"]);
    t.heart.interviews.drop("app", "APP-1");
    await t.settle();
    expect(t.view()).toBeNull();

    await t.heart.command("app", "lick", "all long-term");
    await t.settle();
    expect(t.states()).toEqual(["APP-2:open"]);
  });

  it("leaves out cards that already have an open chat and cards created after it started", async () => {
    const t = lickSetup();
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    t.backlog(1);
    t.backlog(2);
    await t.heart.openCardChat("app", "APP-1", "lick APP-1: Card APP-1");
    await t.heart.command("app", "lick", "all");
    t.backlog(3);
    await t.settle();
    expect(t.states()).toEqual(["APP-2:open"]);
    t.heart.interviews.drop("app", "APP-2");
    await t.settle();
    expect(t.view()).toBeNull();
    expect(t.openChats()).toEqual(["APP-1"]);
  });

  it("lets the judge answer, records the decision, promotes the card and opens the next one", async () => {
    const t = lickSetup("ask");
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    t.backlog(1);
    t.backlog(2);
    await t.heart.command("app", "lick", "all");
    await until(() => t.backend.cards.get("app/APP-2")?.status === "ready");
    await t.settle();

    expect(t.backend.cards.get("app/APP-1")?.status).toBe("ready");
    expect(t.heart.decisions.list("app", "interview").map((d) => [d.choice, d.status])).toEqual([
      ["SQLite", "provisional"],
      ["SQLite", "provisional"],
    ]);
    const first = t.heart.sessions.chats.latestForCard("app", "APP-1");
    expect(first?.info.archivedAt).not.toBeNull();
    expect(t.openChats()).toEqual([]);
    expect(t.view()).toBeNull();
    expect(t.heart.notifier.list().map((n) => n.event)).not.toContain("head.question");
  });

  it("sends the lick all's summary when it ends: outcomes, judge decisions and the Ready queue (UI-35)", async () => {
    const t = lickSetup("ask");
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    t.backlog(1);
    t.backlog(2);
    await t.heart.command("app", "lick", "all");
    await until(() => t.heart.notifier.list().some((n) => n.event === "lick.finished"));
    const url = t.heart.notifier.list().find((n) => n.event === "lick.finished")?.url ?? "";
    const id = Number(/^\/p\/app\/runs\/(\d+)$/.exec(url)?.[1]);
    const summary = await t.heart.runs.summary("app", id);
    expect(summary?.interviewed.map((i) => [i.card, i.outcome])).toEqual([
      ["APP-1", "promoted"],
      ["APP-2", "promoted"],
    ]);
    expect(summary?.decisions.map((d) => [d.choice, d.item?.kind])).toEqual([
      ["SQLite", "decision"],
      ["SQLite", "decision"],
    ]);
    expect(summary?.ready.map((c) => c.card)).toEqual(["APP-1", "APP-2"]);
    expect(summary?.failures).toEqual([]);
  });

  it("opens the next card when an interview's card is cancelled or the user archives its chat", async () => {
    const t = lickSetup();
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    for (let n = 1; n <= 3; n++) t.backlog(n);
    await t.heart.command("app", "lick", "all");
    await t.settle();
    expect(t.openChats()).toEqual(["APP-1"]);

    const card = t.backend.cards.get("app/APP-1") as Card;
    t.backend.cards.set("app/APP-1", { ...card, status: "cancelled" });
    await t.heart.cards(t.heart.projects.get("app"));
    await t.settle();
    expect(t.openChats()).toEqual(["APP-2"]);

    t.heart.archiveChat(t.heart.sessions.chats.forCard("app", "APP-2")?.sessionId ?? "");
    await t.settle();
    expect(t.openChats()).toEqual(["APP-3"]);
    expect(t.states()).toEqual(["APP-3:open"]);
  });

  it("frees the slot of an interview waiting for the user, keeps its chat open and counts it", async () => {
    const t = lickSetup("irreducible");
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    t.backlog(1);
    t.backlog(2);
    await t.heart.command("app", "lick", "all");
    await until(() => t.licked.length === 2);
    await t.settle();
    expect(t.states()).toEqual(["APP-1:waiting", "APP-2:waiting"]);
    expect(t.openChats()).toEqual(["APP-1", "APP-2"]);
    expect(t.heart.interviews.waitingCount()).toBe(2);
    const { app } = createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(t.root, "no-ui"),
      settingsRepo: t.paths.settingsRepo,
    });
    expect(await (await app.request("/api/state")).json()).toMatchObject({ interviewsWaiting: 2 });
  });

  it("moves a skipped card to the end once and takes it out when skipped again", async () => {
    const t = lickSetup();
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    for (let n = 1; n <= 3; n++) t.backlog(n);
    await t.heart.command("app", "lick", "all");
    await t.settle();

    t.heart.interviews.skip("app", "APP-2");
    expect(t.states()).toEqual(["APP-1:open", "APP-3:queued", "APP-2:queued"]);
    t.heart.interviews.skip("app", "APP-1");
    await t.settle();
    expect(t.states()).toEqual(["APP-3:open", "APP-2:queued", "APP-1:queued"]);
    expect(t.openChats()).toEqual(["APP-3"]);
    t.heart.interviews.skip("app", "APP-2");
    expect(t.states()).toEqual(["APP-3:open", "APP-1:queued"]);
  });

  it("stops opening interviews on lick stop and ends when the open ones end", async () => {
    const t = lickSetup();
    t.settings.update({ interview: { maxParallel: { autonomous: 2 } } });
    for (let n = 1; n <= 4; n++) t.backlog(n);
    const chat = t.heart.head("app");
    await t.heart.chat(chat.id, "lick all");
    await t.settle();
    expect(chatSays(t.heart, chat.id, "4 near-term backlog card(s)")).toBe(true);

    await t.heart.chat(chat.id, "lick stop");
    expect(chatSays(t.heart, chat.id, "no new interview opens")).toBe(true);
    t.heart.interviews.drop("app", "APP-1");
    await t.settle();
    expect(t.states()).toEqual(["APP-2:open"]);
    expect(t.view()?.state).toBe("stopping");
    t.heart.interviews.drop("app", "APP-2");
    await t.settle();
    expect(t.view()).toBeNull();
    expect(t.openChats()).toEqual([]);
  });

  it("sends `lick <ID>` to the head, not to the queue", async () => {
    const t = lickSetup();
    t.backlog(1);
    const chat = t.heart.head("app");
    await t.heart.chat(chat.id, "lick APP-1: Card APP-1");
    expect(t.licked).toEqual(["APP-1"]);
    expect(t.view()).toBeNull();
  });

  it("keeps the queue, its order, skips and open interviews across a restart and continues", async () => {
    const t = lickSetup();
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    for (let n = 1; n <= 3; n++) t.backlog(n);
    await t.heart.command("app", "lick", "all");
    await t.settle();
    t.heart.interviews.skip("app", "APP-2");
    await until(() => t.licked.length === 1);
    t.heart.stop();

    const restarted = new Heart({
      paths: t.paths,
      db: t.db,
      settings: t.settings,
      backend: t.backend,
      adapters: { fake: t.fake },
      signals: () => ({ cpu: 0.1, memory: 0.1, rateLimitedRecently: false, mergeQueue: 0, freeDiskGb: 100 }),
      update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
      agentTempDirs: [],
    });
    heart = restarted;
    await restarted.recover();
    await restarted.resumeInterviews();
    // The continue turn runs in the background; idle() waits for it.
    await restarted.idle();
    expect(restarted.interviews.view("app")?.entries.map((e) => `${e.card}:${e.state}:${e.skips}`)).toEqual([
      "APP-1:open:0",
      "APP-3:queued:0",
      "APP-2:queued:1",
    ]);
    const chat = restarted.sessions.chats.forCard("app", "APP-1")?.sessionId ?? "";
    expect(restarted.sessions.isLive(chat)).toBe(true);
    expect(chatSays(restarted, chat, "lick APP-1")).toBe(true);
    expect(chatSays(restarted, chat, "boros restarted during this interview")).toBe(true);

    restarted.interviews.drop("app", "APP-1");
    await restarted.interviews.idle();
    await new Promise((r) => setTimeout(r, 20));
    await restarted.interviews.idle();
    expect(restarted.sessions.chats.forCard("app", "APP-3")).toBeDefined();
  });

  it("opens no interview while the session window is at the stop, and opens it when it drops", async () => {
    const t = lickSetup();
    t.backlog(1);
    const reading = (utilization: number | null) =>
      t.heart.usage.onRateLimit("fake", {
        type: "rate_limit",
        window: "session",
        windowMinutes: 300,
        utilization,
        resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
        rejected: false,
        source: "test",
      });
    reading(0.95);
    await t.heart.command("app", "lick", "all");
    await t.settle();
    expect(t.states()).toEqual(["APP-1:queued"]);
    expect(t.view()?.held).toContain("95%");

    reading(null);
    await t.heart.tick();
    await t.settle();
    expect(t.states()).toEqual(["APP-1:open"]);
  });

  it("keeps fewer interviews open in manual mode and switches the whole queue", async () => {
    const t = lickSetup();
    expect(t.settings.get().interview.maxParallel).toEqual({ autonomous: 5, manual: 3 });
    for (let n = 1; n <= 6; n++) t.backlog(n);
    await t.heart.command("app", "lick", "all");
    await t.settle();
    expect(t.openChats()).toHaveLength(5);

    t.heart.interviews.setMode("app", "manual");
    const open = t.heart.sessions.chats.forCard("app", "APP-1")?.sessionId ?? "";
    expect(t.heart.sessions.get(open)?.chatMode).toBe("manual");
    expect(t.view()?.maxParallel).toBe(3);
    t.heart.interviews.drop("app", "APP-1");
    await t.settle();
    expect(t.openChats()).toHaveLength(4);
  });
});

describe("lick all when a head action fails (FIX-25)", () => {
  const promote = (card: string) =>
    `Summary.\n\`\`\`boros-action\n${JSON.stringify({
      action: "promote_card",
      card,
      fields: { risk: "low", writeScope: ["src/**"], acceptance: ["it works"], tokenBudget: 300000 },
    })}\n\`\`\``;

  /**
   * Heads promote the card on `lick` and again on every retry; promoting fails while `failing.left` is above zero
   * (each failed attempt counts it down; -1 fails forever). `heard` keeps the retry messages heads received.
   */
  function failingSetup(failures: number) {
    const failing = { left: failures };
    const heard: string[] = [];
    const env = setup({
      respond: (opts, text) => {
        if (opts.level !== "planner") return "ok";
        const lick = /lick (APP-\d+): [^\n]*$/.exec(text);
        if (lick) return promote(lick[1] as string);
        const retry = /Action promote_card failed: [\s\S]*\(retry \d+ of \d+\)\.$/.exec(text);
        if (retry) {
          heard.push(retry[0]);
          const card = /refused (APP-\d+)/.exec(retry[0])?.[1];
          return card ? promote(card) : "ok";
        }
        return "ok";
      },
    });
    const update = env.backend.updateCard.bind(env.backend);
    env.backend.updateCard = async (...args: Parameters<CardsBackend["updateCard"]>) => {
      if (failing.left !== 0) {
        if (failing.left > 0) failing.left--;
        throw new Error(`GitHub refused ${args[1].id}`);
      }
      return update(...args);
    };
    for (let n = 1; n <= 2; n++)
      env.backend.cards.set(
        `app/APP-${n}`,
        Card.parse({
          ...newCard(`APP-${n}`),
          project: "app",
          status: "backlog",
          backlog: "near-term",
          writeScope: [],
          acceptance: [],
          createdAt: `2026-01-0${n}T00:00:00Z`,
        }),
      );
    env.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    const states = () => env.heart.interviews.view("app")?.entries.map((e) => `${e.card}:${e.state}`) ?? [];
    const status = (n: number) => env.backend.cards.get(`app/APP-${n}`)?.status;
    const chatOf = (card: string) => env.heart.sessions.chats.latestForCard("app", card)?.sessionId ?? "";
    return { ...env, failing, heard, states, status, chatOf };
  }

  it("sends the head its failed action's error in a new turn, and the retry promotes the card", async () => {
    const t = failingSetup(1);
    await t.heart.command("app", "lick", "all");
    await until(() => t.status(1) === "ready" && t.status(2) === "ready");
    await t.heart.idle();

    expect(t.heard).toHaveLength(1);
    expect(t.heard[0]).toContain("GitHub refused APP-1");
    expect(t.heard[0]).toContain("(retry 1 of 2)");
    expect(t.heart.interviews.view("app")).toBeNull();
  });

  it("gives up after the retries: the card leaves its slot, the next one opens and the digest says why", async () => {
    const t = failingSetup(3);
    await t.heart.command("app", "lick", "all");
    await until(() => t.status(2) === "ready");
    await t.heart.idle();

    // Two retries (the default), then no third one.
    expect(t.heard.filter((h) => h.includes("APP-1"))).toHaveLength(2);
    expect(t.heard[1]).toContain("(retry 2 of 2)");
    expect(t.status(1)).toBe("backlog");
    expect(t.states()).toEqual(["APP-1:waiting"]);
    expect(chatSays(t.heart, t.chatOf("APP-1"), "lick all moved on")).toBe(true);
    const digest = await t.heart.digestOf("app");
    const item = digest.items.find((i) => i.ref === "APP-1");
    expect(item?.kind).toBe("failure");
    expect(item?.detail).toContain("lick all gave up its interview");
    expect(item?.detail).toContain("GitHub refused APP-1");
  });

  it("follows the interview.actionRetries setting", async () => {
    const t = failingSetup(-1);
    t.settings.update({ interview: { actionRetries: 0 } });
    await t.heart.command("app", "lick", "all");
    await until(() => t.states().join() === "APP-1:waiting,APP-2:waiting");
    await t.heart.idle();
    expect(t.heard).toEqual([]);
  });

  it("frees the slot of an interview whose action waits for the user's confirmation", async () => {
    const env = setup({
      respond: (opts, text) => {
        if (opts.level !== "planner") return "ok";
        return /lick APP-\d+: [^\n]*$/.test(text)
          ? `Needs a release.\n\`\`\`boros-action\n${JSON.stringify({ action: "release", version: "v1.0.0", notes: "n" })}\n\`\`\``
          : "ok";
      },
    });
    for (let n = 1; n <= 2; n++)
      env.backend.cards.set(
        `app/APP-${n}`,
        Card.parse({
          ...newCard(`APP-${n}`),
          project: "app",
          status: "backlog",
          backlog: "near-term",
          writeScope: [],
          acceptance: [],
          createdAt: `2026-01-0${n}T00:00:00Z`,
        }),
      );
    env.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    await env.heart.command("app", "lick", "all");
    const states = () => env.heart.interviews.view("app")?.entries.map((e) => `${e.card}:${e.state}`) ?? [];
    await until(() => states().join() === "APP-1:waiting,APP-2:waiting");
    expect(env.heart.listPendingActions()).toHaveLength(2);
  });
});

describe("lick all across a quota pause (principle 5)", () => {
  const judged = `Judged.\n\`\`\`boros-judgement\n${JSON.stringify({
    answers: [
      {
        id: "db",
        verdict: "decide",
        choice: "SQLite",
        rationale: "built in",
        confidence: "high",
        reversalCost: "low",
        door: "two-way",
      },
    ],
  })}\n\`\`\``;
  const isJudge = (o: { instructions: string }) => o.instructions.includes("You are the boros judge");
  const HOUR = 3_600_000;

  /**
   * Heads ask one question on `lick`, the judge answers it, and the head then promotes the card. While `limit.on`
   * names who is refused, that agent's turns end with the runtime's limit: the head's turn after the judge's answer,
   * or the judge's.
   */
  function limitedSetup(cards: number) {
    let clock = Date.now();
    const limit: { on: "head" | "judge" | null } = { on: "head" };
    const env = setup(
      {
        quota: (opts, text) => {
          const hit =
            limit.on === "head"
              ? opts.level === "planner" && text.includes("Which database for")
              : limit.on === "judge" && isJudge(opts);
          return hit ? { resetsAt: new Date(clock + HOUR).toISOString() } : undefined;
        },
        respond: (opts, text) => {
          if (isJudge(opts)) return judged;
          if (opts.level !== "planner") return "ok";
          const answered = /Which database for (APP-\d+)\?: SQLite/.exec(text);
          if (answered)
            return `Summary.\n\`\`\`boros-action\n${JSON.stringify({
              action: "promote_card",
              card: answered[1],
              fields: { risk: "low", writeScope: ["src/**"], acceptance: ["it works"], tokenBudget: 300000 },
            })}\n\`\`\``;
          // The first lick, or the heart asking for the questions again after a refused judge.
          const id =
            /lick (APP-\d+)/.exec(text)?.[1] ?? (text.includes("ask them again") ? "APP-1" : undefined);
          if (!id) return "ok";
          return `Questions.\n\`\`\`boros-questions\n${JSON.stringify({
            groups: [
              {
                title: "db",
                questions: [
                  {
                    id: "db",
                    text: `Which database for ${id}?`,
                    options: [{ label: "SQLite" }, { label: "Postgres" }],
                    recommended: 0,
                    reason: "simplest",
                  },
                ],
              },
            ],
          })}\n\`\`\``;
        },
      },
      undefined,
      { now: () => new Date(clock) },
    );
    for (let n = 1; n <= cards; n++)
      env.backend.cards.set(
        `app/APP-${n}`,
        Card.parse({
          ...newCard(`APP-${n}`),
          project: "app",
          status: "backlog",
          backlog: "near-term",
          writeScope: [],
          acceptance: [],
          createdAt: `2026-01-${String(n).padStart(2, "0")}T00:00:00Z`,
        }),
      );
    const states = () => env.heart.interviews.view("app")?.entries.map((e) => `${e.card}:${e.state}`) ?? [];
    const paused = () =>
      env.heart.interviews
        .pausedByQuota()
        .map((p) => p.card)
        .sort();
    const status = (n: number) => env.backend.cards.get(`app/APP-${n}`)?.status;
    const allReady = () => Array.from({ length: cards }, (_, i) => status(i + 1)).every((s) => s === "ready");
    const chatOf = (card: string) => env.heart.sessions.chats.latestForCard("app", card)?.sessionId ?? "";
    const pauses = (card: string) =>
      env.heart.sessions.messages(chatOf(card)).filter((m) => m.text.startsWith("Paused:")).length;
    const advance = (ms: number) => {
      clock += ms;
    };
    return { ...env, limit, states, paused, status, allReady, chatOf, pauses, advance, now: () => clock };
  }

  const five = ["APP-1", "APP-2", "APP-3", "APP-4", "APP-5"];

  it("marks an interview whose head hit the limit as paused by quota, not answered", async () => {
    const t = limitedSetup(7);
    await t.heart.command("app", "lick", "all");
    await until(() => t.paused().length === 5);

    expect(t.paused()).toEqual(five);
    expect(t.states()).toEqual([...five.map((c) => `${c}:open`), "APP-6:queued", "APP-7:queued"]);
    expect(t.pauses("APP-1")).toBe(1);
    await t.heart.tick();
    await t.heart.idle();
    expect(t.paused()).toEqual(five);
  });

  it("continues every paused interview when the window resets and finishes the queue", async () => {
    const t = limitedSetup(7);
    await t.heart.command("app", "lick", "all");
    await until(() => t.paused().length === 5);

    t.limit.on = null;
    t.advance(HOUR + 1);
    await t.heart.tick();
    await until(() => t.allReady() && t.heart.interviews.view("app") === null);

    expect(t.allReady()).toBe(true);
    expect(t.heart.interviews.view("app")).toBeNull();
    expect(t.paused()).toEqual([]);
  });

  it("tries again before the reset and stays paused while refused, saying so once", async () => {
    const t = limitedSetup(1);
    await t.heart.command("app", "lick", "all");
    await until(() => t.paused().length === 1);
    const asked = () =>
      t.heart.sessions.messages(t.chatOf("APP-1")).filter((m) => m.text.includes("quota stopped your last"))
        .length;

    t.advance(16 * 60_000);
    await t.heart.tick();
    await until(() => asked() === 1);
    await t.heart.idle();
    expect(t.paused()).toEqual(["APP-1"]);
    expect(t.pauses("APP-1")).toBe(1);

    t.limit.on = null;
    t.advance(16 * 60_000);
    await t.heart.tick();
    await until(() => t.status(1) === "ready");
    expect(t.status(1)).toBe("ready");
  });

  it("pauses, instead of waiting for the user, when the judge hits the limit", async () => {
    const t = limitedSetup(1);
    t.limit.on = "judge";
    await t.heart.command("app", "lick", "all");
    await until(() => t.paused().length === 1);

    expect(t.states()).toEqual(["APP-1:open"]);
    expect(t.heart.decisions.list("app", "interview")).toEqual([]);
    expect(t.heart.notifier.list().map((n) => n.event)).not.toContain("head.question");

    t.limit.on = null;
    t.advance(HOUR + 1);
    await t.heart.tick();
    await until(() => t.status(1) === "ready");
    expect(t.status(1)).toBe("ready");
  });

  it("keeps an interview paused across a restart and continues it once, after the reset", async () => {
    const t = limitedSetup(1);
    await t.heart.command("app", "lick", "all");
    await until(() => t.paused().length === 1);
    await t.heart.idle();
    t.heart.stop();

    const restarted = new Heart({
      paths: t.paths,
      db: t.db,
      settings: t.settings,
      backend: t.backend,
      adapters: { fake: t.fake },
      signals: () => ({ cpu: 0.1, memory: 0.1, rateLimitedRecently: false, mergeQueue: 0, freeDiskGb: 100 }),
      update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
      agentTempDirs: [],
      quotaMarginMs: 0,
      now: () => new Date(t.now()),
    });
    heart = restarted;
    await restarted.recover();
    await restarted.resumeInterviews();
    await restarted.idle();
    const chat = t.chatOf("APP-1");
    expect(chatSays(restarted, chat, "boros restarted during this interview")).toBe(false);

    t.limit.on = null;
    t.advance(HOUR + 1);
    await restarted.tick();
    await until(() => t.status(1) === "ready");
    expect(t.status(1)).toBe("ready");
  });

  it("continues paused interviews at once on boros resume", async () => {
    const t = limitedSetup(1);
    await t.heart.command("app", "lick", "all");
    await until(() => t.paused().length === 1);

    t.limit.on = null;
    expect(await t.heart.resumeQuota("app")).toContain("APP-1");
    await until(() => t.status(1) === "ready");
    expect(t.status(1)).toBe("ready");
  });

  it("opens queued interviews once the window that held them has reset, with nothing running", async () => {
    const t = limitedSetup(1);
    t.limit.on = null;
    t.heart.usage.onRateLimit("fake", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: 0.95,
      resetsAt: new Date(t.now() + HOUR).toISOString(),
      rejected: false,
      source: "test",
    });
    await t.heart.command("app", "lick", "all");
    expect(t.states()).toEqual(["APP-1:queued"]);

    t.advance(HOUR + 1);
    await t.heart.tick();
    await until(() => t.status(1) === "ready");
    expect(t.status(1)).toBe("ready");
  });
});

describe("blocked-card recovery (ADR 0040)", () => {
  /** A heart with a clock the test moves, and APP-1 ready. */
  async function recovering(
    script: FakeScript,
    card: Partial<Card> = {},
    options: { origin?: boolean; lockfileExec?: LockfileExec } = {},
  ) {
    let clock = new Date("2026-12-08T10:00:00.000Z");
    const env = setup(script, undefined, {
      now: () => clock,
      ...(options.lockfileExec ? { lockfileExec: options.lockfileExec } : {}),
    });
    const remote = join(env.root, "origin.git");
    if (options.origin) {
      git(env.root, "init", "-q", "--bare", "-b", "main", remote);
      git(env.code, "remote", "add", "origin", remote);
      git(env.code, "push", "-q", "origin", "main");
    }
    const project = env.heart.projects.get("app");
    await env.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1", card),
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
    const status = () => env.backend.cards.get("app/APP-1")?.status;
    const comments = () => env.backend.comments.filter((c) => c.card === "APP-1").map((c) => c.body);
    const stops = () => comments().filter((b) => b.startsWith("### boros stopped this card"));
    const fangs = () => env.fake.sessions.filter((o) => o.level === "executor");
    const failure = async () =>
      (await env.heart.digestOf("app")).items.find((i) => i.kind === "failure" && i.ref === "APP-1");
    return { ...env, project, remote, bite, later, status, comments, stops, fangs, failure };
  }

  const blockedFang = (summary: string): FakeScript => ({
    respond: (opts) => (opts.level === "investigator" ? approve : report("blocked", { summary })),
    writes: { "src/first.ts": "first\n" },
  });

  it("names the cause in the stop comment and retries once its due time came, on its branch with the cause in the brief", async () => {
    const t = await recovering(blockedFang("the build tool is missing"));
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("**Cause:** `fang_blocked`");
    expect(t.stops().at(-1)).toContain("attempt 1 of 1");
    expect(t.heart.recovery.get("app", "APP-1")?.dueAt).toBe("2026-12-08T10:00:10.000Z");

    await t.later(9_000);
    expect(t.status()).toBe("blocked");
    await t.later(1_000);
    expect(t.status()).toBe("ready");
    expect(t.heart.recovery.get("app", "APP-1")?.dueAt).toBeNull();
    expect(t.comments().at(-1)).toContain("### boros retries this card");
    expect(t.comments().at(-1)).toContain("(`fang_blocked`) the build tool is missing");

    await t.bite();
    const brief = t.fangs().at(-1)?.instructions ?? "";
    expect(brief).toContain("Your worktree is on the card's existing branch");
    expect(brief).toContain("**Cause:** `fang_blocked`");
    expect(brief).toContain("**Why it was blocked:** the build tool is missing");
  });

  it("stores repeated agent failures as a crash, not as the fang reporting blocked", async () => {
    // Every turn repeats one tool call past quality.loopDetection (3), so the session stops it as a failed turn.
    const t = await recovering({
      respond: () => "still working",
      tools: () => Array.from({ length: 3 }, () => ({ name: "Bash", summary: "npm test" })),
    });
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("The agent failed 2 times");
    expect(t.stops().at(-1)).toContain("**Cause:** `crash`");
    expect(t.heart.recovery.get("app", "APP-1")?.cause).toBe("crash");
  });

  it("sends a card that used its retries to the digest with the cause, the attempts and the last stop reason", async () => {
    const t = await recovering(blockedFang("the build tool is missing"));
    await t.bite();
    await t.later(10_000);
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("No automatic retry");
    await t.later(3_600_000);
    expect(t.status()).toBe("blocked");
    const item = await t.failure();
    expect(item?.detail).toContain("cause fang_blocked, 1 automatic retry");
    expect(item?.detail).toContain("Last stop: the build tool is missing");
  });

  it("leaves a card waiting for its automatic retry out of the digest", async () => {
    const t = await recovering(blockedFang("the build tool is missing"));
    await t.bite();
    expect(await t.failure()).toBeUndefined();
  });

  it("drops the pending retry when the user retries the card, counting its causes from zero", async () => {
    const t = await recovering(blockedFang("the build tool is missing"));
    await t.bite();
    await t.heart.retryCard("app", "APP-1", "the tool is installed now");
    expect(t.heart.recovery.get("app", "APP-1")).toBeNull();
    await t.bite();
    expect(t.stops().at(-1)).toContain("attempt 1 of 1");
  });

  it("never retries a cancelled card automatically", async () => {
    const t = await recovering(blockedFang("the build tool is missing"));
    await t.bite();
    const card = t.backend.cards.get("app/APP-1") as Card;
    await t.backend.setStatus(t.project, card, "cancelled");
    await t.later(10_000);
    expect(t.status()).toBe("cancelled");
    expect(t.heart.recovery.get("app", "APP-1")).toBeNull();
  });

  it("does not retry a card blocked before causes were stored", async () => {
    const t = await recovering({ respond: () => "ok" }, { status: "blocked" });
    t.backend.cards.set("app/APP-1", { ...(t.backend.cards.get("app/APP-1") as Card), status: "blocked" });
    await t.later(3_600_000);
    expect(t.status()).toBe("blocked");
    expect(t.heart.recovery.get("app", "APP-1")).toBeNull();
  });

  it("retries a crashed run with backoff and forgets its recovery once the card is done", async () => {
    const t = await recovering({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/a.ts": "a\n" },
    });
    const checks = t.backend.checks.bind(t.backend);
    t.backend.checks = async () => {
      throw new Error("ENOSPC: no space left on device");
    };
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("**Cause:** `crash`");
    expect(t.stops().at(-1)).toContain("attempt 1 of 3");

    t.backend.checks = checks;
    await t.later(10_000);
    expect(t.status()).toBe("ready");
    await t.bite();
    expect(t.status()).toBe("done");
    expect(t.heart.recovery.get("app", "APP-1")).toBeNull();
  });

  it("marks a card done instead of running it again when its pull request merged before the crash", async () => {
    const t = await recovering({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/a.ts": "a\n" },
    });
    const merge = t.backend.merge.bind(t.backend);
    // GitHub merges, yet answers with an error (FIX-59).
    Object.assign(t.backend, {
      merge: async (...args: Parameters<CardsBackend["merge"]>) => {
        await merge(args[0], args[1], args[2]);
        throw new Error("Merge already in progress");
      },
    });
    await t.bite();
    expect(t.status()).toBe("blocked");

    await t.later(10_000);
    await t.bite();
    expect(t.status()).toBe("done");
    expect(t.fangs()).toHaveLength(1);
    expect(t.backend.prs).toHaveLength(1);
    expect(t.comments().at(-1)).toContain("Pull request #1 is already merged");
    expect(t.heart.recovery.get("app", "APP-1")).toBeNull();
    expect(t.heart.leases()).toEqual([]);
  });

  it("widens the scope with files changed outside it when the heart may grant them, and retries", async () => {
    const t = await recovering(
      {
        respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
        writes: { "src/other/x.ts": "x\n" },
      },
      { writeScope: ["src/auth/**"] },
    );
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("**Cause:** `out_of_scope`");
    expect(t.comments().some((b) => b.includes("Write scope widened") && b.includes("src/other/x.ts"))).toBe(
      true,
    );
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toContain("src/other/x.ts");

    await t.later(10_000);
    await t.bite();
    expect(t.status()).toBe("done");
  });

  it("sends a card that changed a protected file to the digest without widening its scope", async () => {
    const t = await recovering({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { ".github/workflows/ci.yml": "on: push\n" },
    });
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("No automatic retry");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**"]);
    await t.later(3_600_000);
    expect(t.status()).toBe("blocked");
    expect((await t.failure())?.detail).toContain("cause out_of_scope");
  });

  it("retries a failed CI once on a fresh rebase, then sends it to the digest", async () => {
    const t = await recovering({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/a.ts": "a\n" },
    });
    t.backend.checks = async () => "failure";
    await t.bite();
    expect(t.stops().at(-1)).toContain("**Cause:** `ci_failed`");
    await t.later(10_000);
    await t.bite();
    expect(t.fangs().at(-1)?.instructions).toContain("# Conflict protocol");
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("No automatic retry");
    expect(t.heart.recovery.get("app", "APP-1")?.attempts).toEqual({ ci_failed: 1 });
  });

  const failingCi = async () => {
    const t = await recovering({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/a.ts": "a\n" },
    });
    t.backend.checks = async () => "failure";
    return t;
  };
  const secret = `ghp_${"a".repeat(36)}`;
  const failedJob = {
    job: "check",
    steps: [{ name: "Run pnpm check", startedAt: null, completedAt: null }],
    log: [
      "2026-12-08T10:00:00.0000000Z \u001b[31mAssertionError: expected 1 to be 2\u001b[0m",
      `2026-12-08T10:00:01.0000000Z using ${secret}`,
      "2026-12-08T10:00:02.0000000Z ##[error]Process completed with exit code 1.",
    ].join("\n"),
  };

  it("names the failing job and step and carries its masked log to the issue and the retry brief", async () => {
    const t = await failingCi();
    t.backend.failedJobLogs = [failedJob];
    await t.bite();
    const stop = t.stops().at(-1) ?? "";
    expect(stop).toContain("CI failed on the pull request. Failing: `check` at step `Run pnpm check`.");
    expect(stop).toContain("<details>");
    expect(stop).toContain("AssertionError: expected 1 to be 2");
    expect(stop).toContain("[REDACTED GITHUB TOKEN]");
    expect(stop).not.toContain(secret);
    expect(stop).not.toContain("\u001b");
    expect(t.heart.recovery.get("app", "APP-1")?.reason).toContain("`Run pnpm check`");

    await t.later(10_000);
    await t.bite();
    const brief = t.fangs().at(-1)?.instructions ?? "";
    expect(brief).toContain("### Failing CI log");
    expect(brief).toContain("AssertionError: expected 1 to be 2");
    expect(brief).not.toContain(secret);
  });

  it("states on the issue and in the brief why the log could not be fetched", async () => {
    const t = await failingCi();
    t.backend.failedJobLogs = new Error("HTTP 410: logs expired");
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("could not be fetched: HTTP 410: logs expired");
    await t.later(10_000);
    await t.bite();
    expect(t.fangs().at(-1)?.instructions).toContain("could not be fetched: HTTP 410: logs expired");
  });

  it("drops the failing log once CI passes", async () => {
    const t = await failingCi();
    t.backend.failedJobLogs = [failedJob];
    await t.bite();
    expect(t.db.kvGet("ci-log:app/APP-1")).toContain("AssertionError");
    t.backend.checks = async () => "success";
    await t.later(10_000);
    await t.bite();
    expect(t.status()).toBe("done");
    expect(t.db.kvGet("ci-log:app/APP-1")).toBe("");
  });

  it("keeps a ci_failed retry's rebase and fixes when that retry stops before pushing", async () => {
    let code = "";
    let runs = 0;
    const seen = { fix: false, other: false };
    const t = await recovering(
      {
        respond: (opts, text) => {
          if (opts.level === "investigator") return approve;
          if (!text.startsWith("Implement this card now")) return report("done");
          runs++;
          if (runs === 3) {
            seen.fix = existsSync(join(opts.cwd, "src/fix.ts"));
            seen.other = existsSync(join(opts.cwd, "src/other.ts"));
          }
          if (runs === 2) {
            writeFileSync(join(opts.cwd, "src/fix.ts"), "fix\n");
            return report("blocked", { summary: "the fix needs a decision" });
          }
          return report("done");
        },
        writes: { "src/a.ts": "a\n" },
      },
      {},
      { origin: true },
    );
    code = t.code;
    const checks = t.backend.checks.bind(t.backend);
    // CI fails, and another card merges into main meanwhile, without conflicting.
    t.backend.checks = async () => {
      writeFileSync(join(code, "src/other.ts"), "other\n");
      git(code, "add", "-A");
      git(code, "commit", "-qm", "feat(APP-9): other");
      git(code, "push", "-q", "origin", "main");
      t.backend.checks = async () => "failure";
      return "failure";
    };
    await t.bite();
    expect(t.stops().at(-1)).toContain("**Cause:** `ci_failed`");

    t.backend.checks = checks;
    await t.later(10_000);
    await t.bite();
    expect(t.stops().at(-1)).toContain("**Cause:** `fang_blocked`");

    await t.later(10_000);
    await t.bite();
    expect(seen).toEqual({ fix: true, other: true });
    expect(t.status()).toBe("done");
    const branch = t.backend.prs[0]?.branch ?? "";
    expect(git(t.remote, "show", `${branch}:src/fix.ts`)).toBe("fix\n");
  });

  it("retries a cancelled CI on the unchanged work with a new commit, without implementing the card again", async () => {
    const prompts: string[] = [];
    const t = await recovering(
      {
        respond: (opts, text) => {
          if (opts.level === "investigator") return approve;
          prompts.push(text);
          return report("done");
        },
        writes: { "src/a.ts": "a\n" },
      },
      {},
      { origin: true },
    );
    const checks = t.backend.checks.bind(t.backend);
    t.backend.checks = async () => "cancelled";
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("**Cause:** `ci_cancelled`");
    expect(t.stops().at(-1)).toContain("attempt 1 of 3");
    const branch = t.backend.prs[0]?.branch ?? "";
    const before = git(t.remote, "rev-parse", branch);

    t.backend.checks = checks;
    await t.later(10_000);
    await t.bite();
    expect(t.status()).toBe("done");
    expect(prompts.filter((p) => p.startsWith("Implement this card now"))).toHaveLength(1);
    expect(git(t.remote, "log", "-1", "--format=%s", branch).trim()).toBe("chore(APP-1): retry");
    expect(git(t.remote, "rev-parse", `${branch}^`)).toBe(before);
    expect(t.backend.prs[0]?.merged).toBe(true);
  });

  it("does not retry a card whose review kept requesting changes", async () => {
    const t = await recovering({
      respond: (opts) =>
        opts.level === "investigator"
          ? '```boros-verdict\n{"verdict":"request_changes","findings":["still wrong"]}\n```'
          : report("done"),
      writes: { "src/a.ts": "a\n" },
    });
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("**Cause:** `review_exhausted`");
    expect(t.heart.recovery.get("app", "APP-1")?.dueAt).toBeNull();
  });

  it("rebases a conflicted card, has the fang resolve what remains, and merges once CI is green on the resolution", async () => {
    let reviews = 0;
    let code = "";
    const prompts: string[] = [];
    const t = await recovering(
      {
        respond: (opts, text) => {
          if (opts.level === "investigator") {
            // Another card merges into main while this one is in review.
            if (++reviews === 1) {
              writeFileSync(join(code, "src/a.ts"), "main\n");
              git(code, "add", "-A");
              git(code, "commit", "-qm", "feat(APP-9): other");
              git(code, "push", "-q", "origin", "main");
            }
            return approve;
          }
          prompts.push(text);
          if (text.includes("The rebase stopped with conflicts in"))
            writeFileSync(join(opts.cwd, "src/a.ts"), "main\ncard\n");
          return report("done");
        },
        writes: { "src/a.ts": "card\n" },
      },
      {},
      { origin: true },
    );
    code = t.code;
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("**Cause:** `conflict`");

    await t.later(10_000);
    await t.bite();
    expect(t.status()).toBe("done");
    expect(t.fangs().at(-1)?.instructions).toContain("# Conflict protocol");
    expect(prompts.at(-1)).toContain("- src/a.ts");
    // Only the first run implemented the card: the conflict retry only resolved the rebase.
    expect(prompts.filter((p) => p.startsWith("Implement this card now"))).toHaveLength(1);
    const branch = t.backend.prs[0]?.branch ?? "";
    expect(git(t.remote, "show", `${branch}:src/a.ts`)).toBe("main\ncard\n");
    expect(t.backend.prs[0]?.merged).toBe(true);
  });

  describe("a conflicted lockfile in the conflict remedy (FIX-87)", () => {
    /** The package manager: main's lockfile plus what the card adds. Counts its runs. */
    const packageManager = (ok = true) => {
      const runs: Array<{ cmd: string; args: string[] }> = [];
      const exec: LockfileExec = async (cmd, args, cwd) => {
        runs.push({ cmd, args });
        if (!ok) return { ok: false, out: "ERR_PNPM_FETCH_404 registry unreachable" };
        const lock = readFileSync(join(cwd, "pnpm-lock.yaml"), "utf8");
        writeFileSync(join(cwd, "pnpm-lock.yaml"), `${lock}card: 1\n`);
        return { ok: true, out: "" };
      };
      return { exec, runs };
    };

    /** APP-1 adds a lockfile entry (and src/a.ts); during its review another card changes main the same way. */
    async function conflicted(
      exec: LockfileExec,
      mainFiles: Record<string, string>,
      fang: (text: string, cwd: string) => void = () => {},
    ) {
      let reviews = 0;
      let code = "";
      const prompts: string[] = [];
      const t = await recovering(
        {
          respond: (opts, text) => {
            if (opts.level === "investigator") {
              if (++reviews === 1) {
                for (const [f, content] of Object.entries(mainFiles)) writeFileSync(join(code, f), content);
                git(code, "add", "-A");
                git(code, "commit", "-qm", "feat(APP-9): other");
                git(code, "push", "-q", "origin", "main");
              }
              return approve;
            }
            prompts.push(text);
            // Only the first run adds the dependency: later turns leave the lockfile to the remedy.
            if (text.startsWith("Implement this card now"))
              writeFileSync(join(opts.cwd, "pnpm-lock.yaml"), "base: 1\ncard-only: 1\n");
            fang(text, opts.cwd);
            return report("done");
          },
          writes: { "src/a.ts": "card\n" },
        },
        { writeScope: ["src/**", "pnpm-lock.yaml"] },
        { origin: true, lockfileExec: exec },
      );
      code = t.code;
      await t.bite();
      expect(t.status()).toBe("blocked");
      expect(t.stops().at(-1)).toContain("**Cause:** `conflict`");
      await t.later(10_000);
      await t.bite();
      return { t, prompts };
    }

    it("regenerates the lockfile with the package manager and merges without asking the fang", async () => {
      const pm = packageManager();
      const { t, prompts } = await conflicted(pm.exec, { "pnpm-lock.yaml": "base: 1\nmain: 1\n" });
      expect(t.status()).toBe("done");
      expect(pm.runs).toEqual([{ cmd: "pnpm", args: ["install", "--lockfile-only", "--ignore-scripts"] }]);
      expect(prompts.some((p) => p.includes("The rebase stopped with conflicts in"))).toBe(false);
      const branch = t.backend.prs[0]?.branch ?? "";
      expect(git(t.remote, "show", `${branch}:pnpm-lock.yaml`)).toBe("base: 1\nmain: 1\ncard: 1\n");
      expect(t.backend.prs[0]?.merged).toBe(true);
    });

    it("sends the fang only the conflicts left, saying which lockfile it regenerated", async () => {
      const pm = packageManager();
      const { t, prompts } = await conflicted(
        pm.exec,
        { "pnpm-lock.yaml": "base: 1\nmain: 1\n", "src/a.ts": "main\n" },
        (text, cwd) => {
          if (text.includes("The rebase stopped with conflicts in"))
            writeFileSync(join(cwd, "src/a.ts"), "main\ncard\n");
        },
      );
      expect(t.status()).toBe("done");
      const prompt = prompts.find((p) => p.includes("The rebase stopped with conflicts in")) ?? "";
      expect(prompt).toContain("- src/a.ts");
      expect(prompt).not.toContain("- pnpm-lock.yaml");
      expect(prompt).toContain("boros already regenerated pnpm-lock.yaml with the package manager");
      const branch = t.backend.prs[0]?.branch ?? "";
      expect(git(t.remote, "show", `${branch}:pnpm-lock.yaml`)).toBe("base: 1\nmain: 1\ncard: 1\n");
    });

    it("hands the lockfile to the fang with the error when the package manager fails", async () => {
      const pm = packageManager(false);
      const { t, prompts } = await conflicted(
        pm.exec,
        { "pnpm-lock.yaml": "base: 1\nmain: 1\n" },
        (text, cwd) => {
          if (text.includes("The rebase stopped with conflicts in"))
            writeFileSync(join(cwd, "pnpm-lock.yaml"), "base: 1\nmain: 1\ncard-only: 1\n");
        },
      );
      expect(t.status()).toBe("done");
      const prompt = prompts.find((p) => p.includes("The rebase stopped with conflicts in")) ?? "";
      expect(prompt).toContain("- pnpm-lock.yaml");
      expect(prompt).toContain("Regenerating these lockfiles failed; run the package manager yourself:");
      expect(prompt).toContain("ERR_PNPM_FETCH_404 registry unreachable");
    });
  });

  it("records a merge that needed conflict rework, and notes in the digest when it lowers the shared-file limit", async () => {
    let reviews = 0;
    let code = "";
    const t = await recovering(
      {
        respond: (opts, text) => {
          if (opts.level === "investigator") {
            if (++reviews === 1) {
              writeFileSync(join(code, "src/a.ts"), "main\n");
              git(code, "add", "-A");
              git(code, "commit", "-qm", "feat(APP-9): other");
              git(code, "push", "-q", "origin", "main");
            }
            return approve;
          }
          if (text.includes("The rebase stopped with conflicts in"))
            writeFileSync(join(opts.cwd, "src/a.ts"), "main\ncard\n");
          return report("done");
        },
        writes: { "src/a.ts": "card\n" },
      },
      {},
      { origin: true },
    );
    code = t.code;
    // Four earlier merges, one with conflict rework: the fifth, conflicted, takes the share to 40% (over 30%).
    for (const [i, conflict] of [false, true, false, false].entries())
      t.heart.conflictFeedback.recordMerge("app", `APP-${20 + i}`, conflict, 2, 0.3);
    await t.bite();
    await t.later(10_000);
    await t.bite();
    expect(t.status()).toBe("done");
    expect(t.heart.conflictFeedback.share("app")).toEqual({ conflicted: 2, merges: 5 });
    expect(t.heart.conflictFeedback.limit("app", 2)).toBe(1);
    const note = (await t.heart.digest.view("app")).items.find((i) => i.kind === "note");
    expect(note?.title).toBe("Shared-file limit lowered to 1");
    expect(note?.detail).toContain("conflict rework in 2 of the last 5 merges (40%)");
  });

  it("counts a resolution that fails CI as an attempt of the conflict", async () => {
    let reviews = 0;
    let code = "";
    const t = await recovering(
      {
        respond: (opts, text) => {
          if (opts.level === "investigator") {
            if (++reviews === 1) {
              writeFileSync(join(code, "src/a.ts"), "main\n");
              git(code, "add", "-A");
              git(code, "commit", "-qm", "feat(APP-9): other");
              git(code, "push", "-q", "origin", "main");
            }
            return approve;
          }
          if (text.includes("The rebase stopped with conflicts in"))
            writeFileSync(join(opts.cwd, "src/a.ts"), "main\ncard\n");
          return report("done");
        },
        writes: { "src/a.ts": "card\n" },
      },
      {},
      { origin: true },
    );
    code = t.code;
    await t.bite();
    t.backend.checks = async () => "failure";
    await t.later(10_000);
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("**Cause:** `conflict`");
    expect(t.stops().at(-1)).toContain("attempt 2 of 3");
    expect(t.backend.prs[0]?.merged).toBe(false);
  });
});

describe("card cache and reconcile with GitHub (HEART-54)", () => {
  const idle = (opts: { level: string }) => (opts.level === "investigator" ? approve : report("done"));

  /** A heart reconciling every 60 s on an injected clock, counting each listing of its backend by project. */
  function cached(extra: { freeDiskGb?: number } = {}) {
    let now = new Date("2026-12-08T10:00:00Z");
    const env = setup({ respond: idle }, undefined, { now: () => now, ...extra });
    env.settings.update({ github: { reconcileSeconds: 60 } });
    const listed: string[] = [];
    const list = env.backend.listCards.bind(env.backend);
    env.backend.listCards = async (project) => {
      listed.push(project.slug);
      return list(project);
    };
    const seed = (slug: string, id: string, status: Card["status"]) =>
      env.backend.createCard(
        env.heart.projects.get(slug),
        Card.parse({ ...newCard(id), project: slug, status, createdAt: "2026-12-08T00:00:00Z" }),
      );
    return {
      ...env,
      listed,
      seed,
      advance: (seconds: number) => {
        now = new Date(now.getTime() + seconds * 1000);
      },
    };
  }

  it("lists each hungry project's cards once per interval, however many ticks run", async () => {
    // A low disk starts nothing, so both eats stay hungry with a ready card each.
    const t = cached({ freeDiskGb: 1 });
    t.heart.projects.upsert({
      slug: "other",
      name: "Other",
      repos: [{ name: "web", path: t.code, github: "me/other" }],
    });
    await t.seed("app", "APP-1", "ready");
    await t.seed("other", "OTH-1", "ready");
    await t.heart.command("app", "eat");
    await t.heart.command("other", "eat");
    expect(t.heart.economy.hungry("app") && t.heart.economy.hungry("other")).toBe(true);

    t.advance(60);
    t.listed.length = 0;
    for (let i = 0; i < 11; i++) {
      await t.heart.tick();
      t.advance(5);
    }
    expect(t.listed.sort()).toEqual(["app", "other"]);
    expect(t.heart.runningCards()).toEqual([]);
  });

  it("decides from the cache between two reconciles: a card added on GitHub meanwhile waits for the next", async () => {
    const t = cached();
    const project = t.heart.projects.get("app");
    await t.seed("app", "APP-1", "ready");
    expect((await t.heart.cards(project)).map((c) => c.id)).toEqual(["APP-1"]);
    await t.seed("app", "APP-2", "ready");
    t.advance(30);
    expect((await t.heart.cards(project)).map((c) => c.id)).toEqual(["APP-1"]);
    t.advance(30);
    expect((await t.heart.cards(project)).map((c) => c.id)).toEqual(["APP-1", "APP-2"]);
    expect(t.listed).toEqual(["app", "app"]);
  });

  it("removes a card gone from GitHub at the next reconcile", async () => {
    const t = cached();
    const project = t.heart.projects.get("app");
    await t.seed("app", "APP-1", "ready");
    await t.seed("app", "APP-2", "ready");
    await t.heart.cards(project);
    t.backend.cards.delete("app/APP-1");
    t.advance(60);
    expect((await t.heart.cards(project)).map((c) => c.id)).toEqual(["APP-2"]);
    expect(t.heart.cardStatuses("app")).toEqual(["ready"]);
  });

  it("has a card boros moved in the cache at once, and reconciles that project right away", async () => {
    const t = cached();
    const project = t.heart.projects.get("app");
    await t.seed("app", "APP-1", "in_progress");
    await t.heart.cards(project);
    // After a restart the orphaned card goes back to Ready through the backend.
    await t.heart.recover();
    expect(t.listed).toEqual(["app"]);
    expect(t.heart.cardStatuses("app")).toEqual(["ready"]);
    await t.heart.cards(project);
    expect(t.listed).toEqual(["app", "app"]);
  });

  it("keeps the last cache when a reconcile fails, reports it and retries the next interval", async () => {
    const t = cached();
    const project = t.heart.projects.get("app");
    await t.seed("app", "APP-1", "ready");
    await t.heart.cards(project);
    let failures = 0;
    const list = t.backend.listCards;
    t.backend.listCards = async () => {
      failures += 1;
      throw new Error("GitHub answered 502");
    };
    t.advance(60);
    expect((await t.heart.cards(project)).map((c) => c.id)).toEqual(["APP-1"]);
    await t.heart.tick();
    expect(failures).toBe(1);
    await until(() => t.heart.notifier.list().some((n) => n.event === "heart.problem"));
    const problem = t.heart.notifier.list().find((n) => n.event === "heart.problem");
    expect(problem?.title).toBe("Problem in card reconcile of app");
    t.backend.listCards = list;
    t.advance(60);
    await t.heart.cards(project);
    expect(t.listed).toEqual(["app", "app"]);
  });

  it("runs a tick at once when boros moves a card, without waiting for the loop's timer", async () => {
    const t = cached();
    let feasts = 0;
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "feast.updated") feasts += 1;
    });
    // At start, recovery puts the orphaned card back in Ready: that write wakes the loop.
    await t.seed("app", "APP-1", "in_progress");
    t.heart.start(60 * 60 * 1000);
    await until(() => feasts > 0);
    expect(t.heart.cardStatuses("app")).toEqual(["ready"]);
    expect(feasts).toBeGreaterThan(0);
  });

  /** Count the heart's ticks in `timeline`, whoever starts them. */
  function countTicks(h: Heart, timeline: string[]): void {
    const tick = h.tick.bind(h);
    h.tick = () => {
      timeline.push("tick");
      return tick();
    };
  }

  /** Let ticks woken by earlier events end, so the next one is told apart. */
  const settle = () => new Promise((r) => setTimeout(r, 300));

  it("runs a tick at once when the user answers a fang's question", async () => {
    let asked = false;
    const env = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-3")] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        if (asked) return report("done");
        asked = true;
        return report("needs_decision", {
          question: "Which library?",
          options: ["a", "b"],
          recommendation: "a",
          irreversible: true,
        });
      },
      writes: { "src/lib.ts": "1\n" },
    });
    const timeline: string[] = [];
    countTicks(env.heart, timeline);
    env.heart.start(60 * 60 * 1000);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await until(() => env.backend.cards.get("app/APP-3")?.status === "needs_decision");
    const fang = env.heart.sessions.list("app").find((s) => s.kind === "fang");
    await settle();
    const before = timeline.length;
    await env.heart.chat(fang?.id ?? "", "use a");
    expect(timeline.length).toBe(before + 1);
    await env.heart.idle();
  });

  it("runs a tick at once when CI finished on a card's branch", async () => {
    const env = setup({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/ci.ts": "1\n" },
    });
    const timeline: string[] = [];
    countTicks(env.heart, timeline);
    const merge = env.backend.merge.bind(env.backend);
    env.backend.merge = async (...args) => {
      timeline.push("merge");
      return merge(...args);
    };
    env.backend.checks = async () => {
      await settle();
      timeline.push("checks");
      return "success";
    };
    await env.backend.createCard(
      env.heart.projects.get("app"),
      Card.parse({ ...newCard("APP-5"), project: "app", status: "ready", createdAt: "2026-12-08T00:00:00Z" }),
    );
    env.heart.start(60 * 60 * 1000);
    await env.heart.command("app", "bite", "APP-5");
    await until(() => timeline.includes("merge"));
    await env.heart.idle();
    const checked = timeline.lastIndexOf("checks");
    expect(checked).toBeGreaterThanOrEqual(0);
    expect(timeline[checked + 1]).toBe("tick");
  });

  it("never wakes the loop before it was started", async () => {
    const t = cached();
    let feasts = 0;
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "feast.updated") feasts += 1;
    });
    await t.seed("app", "APP-1", "in_progress");
    await t.heart.recover();
    await new Promise((r) => setTimeout(r, 50));
    expect(feasts).toBe(0);
  });
});

describe("bugs found mid-run (report_bug)", () => {
  const bug = (path: string, title: string) => ({ title, path, detail: `${title} in ${path}` });
  /** The card a fake executor works on, from its worktree. */
  const cardOf = (cwd: string) => cwd.split("/").at(-1) ?? "";
  const FILES: Record<string, Record<string, string>> = {
    "APP-1": { "src/a/a.ts": "a\n" },
    "APP-2": { "src/b/b.ts": "b\n" },
    "FIX-0": { "lib/zero.ts": "0\n" },
    "FIX-1": { "lib/x.ts": "x\n" },
    "FIX-2": { "lib/y.ts": "y\n" },
  };
  const ask = report("needs_decision", {
    question: "Publish it?",
    options: ["yes", "no"],
    recommendation: "yes",
    irreversible: true,
  });
  const plan = (cards: unknown[]) =>
    `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards })}\n\`\`\``;
  const storedFix = (id: string, path: string) =>
    Card.parse({
      ...newCard(id, { type: "fix", writeScope: [path] }),
      priorityCritical: true,
      project: "app",
      status: "ready",
      createdAt: "2026-12-05T00:00:00Z",
    });

  function bugSetup(
    fang: (card: string, text: string) => string,
    cards: unknown[] = [newCard("APP-1", { writeScope: ["src/a/**"] })],
  ) {
    const heard = new Map<string, string[]>();
    const t = setup({
      respond: (opts, text) => {
        if (opts.level === "planner") return plan(cards);
        if (opts.level === "investigator") return approve;
        const card = cardOf(opts.cwd);
        heard.set(card, [...(heard.get(card) ?? []), text]);
        if (text.includes("boros-duplicates")) return "Not sure.";
        return fang(card, text);
      },
      writes: (opts) => FILES[cardOf(opts.cwd)] ?? {},
    });
    const fangOf = (card: string) =>
      t.heart.sessions.list("app").find((s) => s.kind === "fang" && s.cardId === card)?.id ?? "";
    const status = (card: string) => t.backend.cards.get(`app/${card}`)?.status;
    return { ...t, heard, fangOf, status };
  }

  it("files a deduplicated card at once, while the card that found it keeps running", async () => {
    const t = bugSetup(
      (card, text) => {
        if (card !== "APP-1") return report("done");
        if (text.startsWith("Implement"))
          return report("report_bug", {
            findings: [
              bug("lib/x.ts", "Lint config rejects tabs"),
              bug("lib/x.ts", "Lint config rejects tabs"),
            ],
          });
        return report("done");
      },
      [newCard("APP-1", { writeScope: ["src/a/**"] })],
    );
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await until(() => (t.heard.get("APP-1") ?? []).some((m) => m.includes("boros filed")));
    // Filed before the card finished, once.
    expect(t.status("APP-1")).toBe("in_progress");
    expect([...t.backend.cards.keys()].filter((k) => k.includes("FIX"))).toEqual(["app/FIX-1"]);
    expect(t.heard.get("APP-1")?.at(-1)).toContain("boros filed FIX-1");
    // A plain finding is not critical and waits for the card that found it.
    expect(t.backend.cards.get("app/FIX-1")).toMatchObject({ priorityCritical: false, dependsOn: ["APP-1"] });
    await t.heart.idle();
    expect(t.status("APP-1")).toBe("done");
  });

  it("makes a bug that blocks the card a critical fix based on the default branch", async () => {
    const t = bugSetup((card, text) =>
      card === "APP-1" && text.startsWith("Implement")
        ? report("report_bug", { blocks: "card", findings: [bug("lib/x.ts", "Lint config rejects tabs")] })
        : report("done"),
    );
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => t.backend.cards.has("app/FIX-1"));
    expect(t.backend.cards.get("app/FIX-1")).toMatchObject({
      type: "fix",
      priorityCritical: true,
      dependsOn: [],
    });
    await t.heart.idle();
  });

  it("files a new critical fix for a blocker that repeats a backlog card, so the finder never waits on it", async () => {
    const t = bugSetup((card, text) =>
      card === "APP-1" && text.startsWith("Implement")
        ? report("report_bug", { blocks: "card", findings: [bug("lib/x.ts", "Lint config rejects tabs")] })
        : report("done"),
    );
    await createCards(t.heart, []);
    // A reminder for the same problem, never picked by the scheduler, without scope or criteria yet.
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({
        id: "APP-9",
        title: "Lint config rejects tabs everywhere",
        project: "app",
        repo: "web",
        type: "fix",
        risk: "low",
        status: "backlog",
        backlog: "near-term",
        version: "v1",
        createdAt: "2026-12-05T00:00:00Z",
        skills: [],
        dependsOn: [],
        consumes: [],
        produces: [],
        writeScope: [],
        acceptance: [],
        references: [],
        tokenBudget: 300000,
      }),
    );
    await t.heart.command("app", "eat");
    await t.heart.idle();
    expect(t.backend.cards.get("app/FIX-1")).toMatchObject({ priorityCritical: true, dependsOn: [] });
    expect(t.status("FIX-1")).toBe("done");
    expect(t.status("APP-1")).toBe("done");
    expect(t.status("APP-9")).toBe("backlog");
    expect(
      t.backend.comments.some(
        (c) => c.card === "APP-9" && c.body.includes("the critical fix FIX-1 was filed"),
      ),
    ).toBe(true);
  });

  it("parks the card a bug blocks, gives its slot to the fix and resumes it after the fix merges", async () => {
    const t = bugSetup((card, text) => {
      if (card === "FIX-0") return text.startsWith("Implement") ? ask : report("done");
      if (card !== "APP-1") return report("done");
      if (text.startsWith("Implement")) return ask;
      if (text.includes("The user answered: go") && !text.includes("FIX-1 ended"))
        return report("report_bug", {
          blocks: "card",
          findings: [bug("lib/x.ts", "Lint config rejects tabs")],
        });
      return report("done");
    });
    t.settings.update({ scheduler: { maxAgents: 1 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => t.status("APP-1") === "needs_decision");
    // Every slot taken: a critical fix still starts, in the express slot, and holds it.
    await t.backend.createCard(t.heart.projects.get("app"), storedFix("FIX-0", "lib/zero.ts"));
    await t.heart.tick();
    await until(() => t.status("FIX-0") === "needs_decision");

    await t.heart.chat(t.fangOf("APP-1"), "go");
    await until(() => t.status("FIX-1") === "done");
    // The fix ran in the slot APP-1 yielded: the only one, while FIX-0 held the express slot.
    expect(t.status("FIX-0")).toBe("needs_decision");
    expect(
      t.backend.comments.some((c) => c.card === "APP-1" && c.body.includes("boros paused this card")),
    ).toBe(true);
    await until(() => t.status("APP-1") === "done");
    expect(t.backend.prs.map((p) => p.card)).toEqual(["FIX-1", "APP-1"]);
    expect(t.heard.get("APP-1")?.some((m) => m.includes("FIX-1 ended"))).toBe(true);
    // Its work was kept on its branch while it waited.
    const log = git(t.code, "log", "--format=%s", "feat/APP-1-card-app-1");
    expect(log).toContain("wip(APP-1): kept while waiting for FIX-1");
    await t.heart.chat(t.fangOf("FIX-0"), "go");
    await t.heart.idle();
  });

  it("starts a critical fix in the express slot when every slot is taken, and only one", async () => {
    const t = bugSetup((_card, text) => (text.startsWith("Implement") ? ask : report("done")));
    t.settings.update({ scheduler: { maxAgents: 1 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => t.status("APP-1") === "needs_decision");
    const project = t.heart.projects.get("app");
    await t.backend.createCard(project, storedFix("FIX-0", "lib/zero.ts"));
    await t.backend.createCard(project, storedFix("FIX-1", "lib/x.ts"));
    await t.heart.tick();
    expect(t.heart.runningCards().sort()).toEqual(["app/APP-1", "app/FIX-0"]);
    expect(t.status("FIX-1")).toBe("ready");
    for (const card of ["APP-1", "FIX-0"]) {
      await until(() => t.fangOf(card) !== "" && t.status(card) === "needs_decision");
      await t.heart.chat(t.fangOf(card), "go");
    }
    await until(() => t.status("FIX-1") === "needs_decision");
    await t.heart.chat(t.fangOf("FIX-1"), "go");
    await t.heart.idle();
  });

  it("pauses a low-priority fang at a turn boundary for a bug that blocks everything, and resumes it", async () => {
    const t = bugSetup(
      (card, text) => {
        if (card === "APP-1" && text.includes("The user answered: go") && !text.includes("ended"))
          return report("report_bug", {
            blocks: "everything",
            findings: [
              bug("lib/x.ts", "Lint config rejects tabs"),
              bug("lib/y.ts", "Database migration drops column"),
            ],
          });
        // FIX-1 holds its slot until answered, so FIX-2 can only run in a slot another card yields.
        if (card === "FIX-2") return report("done");
        return text.startsWith("Implement") ? ask : report("done");
      },
      [
        newCard("APP-1", { writeScope: ["src/a/**"] }),
        // Later version: the scheduler would pick it last, so it is the one to pause.
        newCard("APP-2", { writeScope: ["src/b/**"], version: "v2" }),
      ],
    );
    t.settings.update({ scheduler: { maxAgents: 2 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => t.status("APP-1") === "needs_decision" && t.status("APP-2") === "needs_decision");
    await t.backend.createCard(t.heart.projects.get("app"), storedFix("FIX-0", "lib/zero.ts"));
    await t.heart.tick();
    await until(() => t.status("FIX-0") === "needs_decision");

    await t.heart.chat(t.fangOf("APP-1"), "go");
    await until(() => t.heart.runner.pauseRequested("app", "APP-2"));
    // FIX-1 took the slot APP-1 yielded; FIX-2 has none, and the express slot is FIX-0's.
    expect(t.heart.runningCards()).toContain("app/FIX-1");
    expect(t.heart.runningCards()).not.toContain("app/FIX-2");
    // The pause takes effect at APP-2's next turn boundary: after the user's answer, before it is sent.
    await t.heart.chat(t.fangOf("APP-2"), "go");
    await until(() => t.status("FIX-2") === "done");
    expect(t.heart.runner.parkedCards().map((p) => p.card)).toContain("APP-2");
    await until(() => t.status("APP-2") === "done");
    const resumed = t.heard.get("APP-2")?.at(-1) ?? "";
    expect(resumed).toContain("FIX-2 ended");
    expect(resumed).toContain("The user answered: go");
    expect(git(t.code, "log", "--format=%s", "feat/APP-2-card-app-2")).toContain(
      "wip(APP-2): kept while waiting for FIX-2",
    );
    // APP-1 waits for both fixes.
    expect(t.status("APP-1")).toBe("in_progress");
    await until(() => t.status("FIX-1") === "needs_decision");
    await t.heart.chat(t.fangOf("FIX-1"), "go");
    await until(() => t.status("APP-1") === "done");
    await t.heart.chat(t.fangOf("FIX-0"), "go");
    await t.heart.idle();
    expect(t.status("APP-1")).toBe("done");
  });

  it("wakes a parked finder when the fix it waits for ends blocked, and tells its fang", async () => {
    const t = bugSetup((card, text) => {
      if (card === "FIX-1") return report("blocked", { summary: "The lint config is owned elsewhere." });
      if (card !== "APP-1") return report("done");
      if (text.startsWith("Implement"))
        return report("report_bug", {
          blocks: "card",
          findings: [bug("lib/x.ts", "Lint config rejects tabs")],
        });
      return report("done");
    });
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => t.status("APP-1") === "done");
    expect(t.status("FIX-1")).toBe("blocked");
    expect(t.heart.runner.parkedCards()).toEqual([]);
    expect(t.heard.get("APP-1")?.at(-1)).toContain("FIX-1 ended blocked");
    await t.heart.idle();
  });

  it("starts no urgent fix, and pauses nobody for it, that the economy does not allow now", async () => {
    const t = bugSetup(
      (card, text) => {
        if (card === "APP-1" && text.includes("The user answered: go") && !text.includes("ended"))
          return report("report_bug", {
            blocks: "everything",
            findings: [bug("lib/x.ts", "Lint config rejects tabs")],
          });
        if (card === "FIX-1") return report("done");
        return text.startsWith("Implement") ? ask : report("done");
      },
      [
        newCard("APP-1", { writeScope: ["src/a/**"] }),
        newCard("APP-2", { writeScope: ["src/b/**"], version: "v2" }),
      ],
    );
    t.settings.update({ scheduler: { maxAgents: 2 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => t.status("APP-1") === "needs_decision" && t.status("APP-2") === "needs_decision");
    await t.backend.createCard(t.heart.projects.get("app"), storedFix("FIX-0", "lib/zero.ts"));
    await t.heart.tick();
    await until(() => t.status("FIX-0") === "needs_decision");
    // As under Always Feasting with a risk it does not take: the fix may not start.
    const eligible = t.heart.economy.eligible.bind(t.heart.economy);
    t.heart.economy.eligible = (project) => (c) => c.id !== "FIX-1" && eligible(project)(c);

    await t.heart.chat(t.fangOf("APP-1"), "go");
    await until(() => t.heart.runner.parkedCards().some((p) => p.card === "APP-1"));
    await t.heart.tick();
    // Neither the slot APP-1 freed nor a pause of APP-2 goes to it.
    expect(t.heart.runningCards()).not.toContain("app/FIX-1");
    expect(t.heart.runner.pauseRequested("app", "APP-2")).toBe(false);

    t.heart.economy.eligible = eligible;
    await t.heart.tick();
    await until(() => t.status("APP-1") === "done");
    expect(t.status("FIX-1")).toBe("done");
    await t.heart.chat(t.fangOf("APP-2"), "go");
    await t.heart.chat(t.fangOf("FIX-0"), "go");
    await t.heart.idle();
  });
});

describe("self-update while eat keeps starting cards (FIX-46)", () => {
  /**
   * boros's own checkout, cloned from a bare origin. Each squash merge of a boros card adds one commit to origin's
   * main, as GitHub does; `latest` reads it.
   */
  function borosCheckout() {
    const root = tempDir("self-update");
    const origin = join(root, "origin.git");
    const seed = join(root, "seed");
    mkdirSync(seed);
    git(root, "init", "-q", "--bare", "-b", "main", origin);
    git(seed, "init", "-q", "-b", "main");
    git(seed, "config", "user.name", "t");
    git(seed, "config", "user.email", "t@t");
    writeFileSync(join(seed, "README.md"), "# boros\n");
    git(seed, "add", "-A");
    git(seed, "commit", "-qm", "init");
    git(seed, "remote", "add", "origin", origin);
    git(seed, "push", "-q", "origin", "main");
    const repo = join(root, "boros");
    git(root, "clone", "-q", origin, repo);
    git(repo, "config", "user.name", "t");
    git(repo, "config", "user.email", "t@t");
    const merge = (title: string) => {
      writeFileSync(join(seed, "merged.txt"), `${title}\n`);
      git(seed, "add", "-A");
      git(seed, "commit", "-qm", title);
      git(seed, "push", "-q", "origin", "main");
    };
    const latest = () => git(seed, "rev-parse", "HEAD").trim();
    const head = () => git(repo, "rev-parse", "HEAD").trim();
    return { repo, merge, latest, head };
  }

  /** A heart whose own project is `boros`, with a fake restart that records the commit it restarts on. */
  function borosHeart(script: FakeScript) {
    const c = borosCheckout();
    const restartedOn: string[] = [];
    const update: HeartUpdate = {
      restart: () => restartedOn.push(c.head()),
      smoke: async () => ({ ok: true, output: "" }),
      install: async () => ({ ok: true, output: "" }),
      build: async () => ({ ok: true, output: "" }),
      settleEveryMs: 0,
    };
    const env = setup(script, undefined, { repoDir: c.repo, update });
    env.heart.projects.upsert({
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: c.repo, github: "me/boros" }],
    });
    const project = env.heart.projects.get("boros");
    const merge = env.backend.merge.bind(env.backend);
    // MemoryBackend.merge drops the title: the squash commit is named after it, as on GitHub.
    Object.assign(env.backend, {
      merge: async (...[p, card, pr, title]: Parameters<CardsBackend["merge"]>) => {
        await merge(p, card, pr);
        c.merge(title);
      },
    });
    const add = (id: string) =>
      env.backend.createCard(
        project,
        Card.parse({
          ...newCard(id, { repo: "boros", writeScope: ["notes/**"] }),
          project: "boros",
          createdAt: "2026-12-08T00:00:00Z",
          status: "ready",
        }),
      );
    const status = (id: string) => env.backend.cards.get(`boros/${id}`)?.status;
    /** The heart that boots after a restart: same state, same checkout, its own fake restart. */
    const restart = (connectivity?: { probe: () => Promise<boolean>; probeEveryMs?: number }) => {
      const again = new Heart({
        ...(connectivity ? { connectivity } : {}),
        paths: env.paths,
        db: env.db,
        settings: env.settings,
        backend: env.backend,
        adapters: { fake: env.fake },
        signals: () => ({
          cpu: 0.1,
          memory: 0.1,
          rateLimitedRecently: false,
          mergeQueue: 0,
          freeDiskGb: 100,
        }),
        quotaMarginMs: 0,
        checksPollMs: 1,
        agentTempDirs: [],
        update: { ...update, checkEveryMs: Number.POSITIVE_INFINITY },
      });
      heart?.stop();
      heart = again;
      again.projects.upsert({ slug: "boros", name: "boros", repos: project.repos });
      return again;
    };
    return { ...env, c, project, add, status, restart, restartedOn };
  }

  it("starts nothing new once a merge makes an update due, restarts on the latest commit and eat goes on", async () => {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/a.md": `${Date.now()}\n` },
    });
    t.settings.update({ scheduler: { maxAgents: 1 } });
    await t.add("BOR-1");
    await t.add("BOR-2");
    await t.add("BOR-3");

    await t.heart.command("boros", "eat");
    await until(() => t.restartedOn.length > 0);
    // The merge of the first card made an update due: no other card started, the heart restarted on main's tip.
    expect(t.restartedOn).toEqual([t.c.latest()]);
    expect([t.status("BOR-1"), t.status("BOR-2"), t.status("BOR-3")]).toEqual(["done", "ready", "ready"]);
    expect(t.heart.runningCards()).toEqual([]);

    // Each restart boots a new heart: eat resumes by itself and every merge brings the heart onto the latest commit.
    for (const next of ["BOR-2", "BOR-3"]) {
      const before = t.restartedOn.length;
      const h = t.restart();
      await h.recover();
      await h.tick();
      await until(() => t.restartedOn.length > before);
      expect(t.status(next)).toBe("done");
      expect(t.restartedOn.at(-1)).toBe(t.c.latest());
    }
  });

  it("shows the pending update and the drain in boros status", async () => {
    const t = borosHeart({
      respond: (opts) =>
        opts.level === "investigator"
          ? approve
          : report("needs_decision", {
              question: "Which library?",
              options: ["a", "b"],
              recommendation: "a",
              irreversible: true,
            }),
      writes: { "notes/a.md": "a\n" },
    });
    await t.add("BOR-1");
    await t.add("BOR-2");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.status("BOR-1") === "needs_decision");
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    const status = await t.heart.command("boros", "rattle");
    expect(status).toContain("Update pending: no new card or interview starts; draining 1 running card(s)");
    expect(status).toContain("In 30 min any still running are checkpointed");
    expect(await t.heart.command("boros", "bite", "BOR-2")).toContain("BOR-2 waits");
    expect(t.status("BOR-2")).toBe("ready");
  });

  it("checkpoints a card still running past the drain deadline; it continues on its branch after the restart", async () => {
    let turns = 0;
    const t = borosHeart({
      respond: (opts) => {
        if (opts.level === "investigator") return approve;
        turns++;
        return turns === 1
          ? report("needs_decision", {
              question: "Which library?",
              options: ["a", "b"],
              recommendation: "a",
              irreversible: true,
            })
          : report("done");
      },
      writes: { "notes/work.md": "half done\n" },
    });
    t.settings.update({ scheduler: { updateDrainMinutes: 0 } });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    // The card waits for the user: it would keep the update waiting forever.
    await until(() => t.status("BOR-1") === "needs_decision");
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();

    expect(t.restartedOn).toEqual([t.c.latest()]);
    const branch = t.db.kvGet("branch:boros/BOR-1") ?? "";
    expect(git(t.c.repo, "show", `${branch}:notes/work.md`)).toBe("half done\n");

    const h = t.restart();
    expect(await h.recover()).toEqual(["boros/BOR-1"]);
    expect(t.status("BOR-1")).toBe("ready");
    // No bite: the first tick after the restart starts it again, though its project does not eat.
    await h.tick();
    expect(h.runningCards()).toEqual(["boros/BOR-1"]);
    await h.idle();
    expect(t.status("BOR-1")).toBe("done");
    const fang = t.fake.sessions.filter((s) => s.level === "executor").at(-1);
    expect(fang?.instructions).toContain(`Your worktree is on the card's existing branch \`${branch}\``);
  });

  /** The fake runtime's sessions of one kind of agent, with their index and the messages sent to each. */
  function agents(fake: FakeAdapter, level: "executor" | "investigator") {
    return fake.sessions.flatMap((opts, index) =>
      opts.level === level
        ? [{ opts, index, messages: fake.messages.filter((m) => m.session === index).map((m) => m.text) }]
        : [],
    );
  }

  /** A card left by a heart that stopped while its fang waited for the user, past the drain deadline (FIX-81). */
  async function drained(script: FakeScript = {}) {
    let turns = 0;
    const t = borosHeart({
      respond: (opts) => {
        if (opts.level === "investigator") return approve;
        turns++;
        return turns === 1
          ? report("needs_decision", {
              question: "Which library?",
              options: ["a", "b"],
              recommendation: "a",
              irreversible: true,
            })
          : report("done");
      },
      writes: { "notes/work.md": "half done\n" },
      ...script,
    });
    t.settings.update({ scheduler: { updateDrainMinutes: 0 } });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.status("BOR-1") === "needs_decision");
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    expect(t.restartedOn).toEqual([t.c.latest()]);
    const h = t.restart();
    await h.recover();
    const branch = t.db.kvGet("branch:boros/BOR-1") ?? "";
    // Where the branch stands after the restart, with the checkpoint's commit.
    const tip = git(t.c.repo, "rev-parse", branch).trim();
    return { ...t, h, branch, tip };
  }

  it("resumes the fang's own runtime session after a drain restart, told why and at which HEAD", async () => {
    const t = await drained();
    await t.h.command("boros", "bite", "BOR-1");
    await t.h.idle();
    expect(t.status("BOR-1")).toBe("done");

    const [before, after, ...more] = agents(t.fake, "executor");
    expect(more).toEqual([]);
    expect(after?.opts.resume).toBe(`fake-${(before?.index ?? 0) + 1}`);
    expect(after?.opts.cwd).toBe(before?.opts.cwd);
    expect(after?.messages[0]).toContain(DRAIN_REASON);
    expect(after?.messages[0]).toContain(t.tip);
    // The heart's session carries on too: one fang session for the card, its history and cost kept.
    const fangs = t.db.all<{ id: string; cost_usd: number }>(
      "SELECT id, cost_usd FROM sessions WHERE card_id = 'BOR-1' AND kind = 'fang'",
    );
    expect(fangs).toHaveLength(1);
    const messages = t.h.sessions.messages(fangs[0]?.id ?? "").map((m) => m.text);
    expect(messages.some((m) => m.includes("Which library?"))).toBe(true);
  });

  it("counts a resumed fang's earlier turns once in its cost and tokens", async () => {
    const t = await drained();
    await t.h.command("boros", "bite", "BOR-1");
    await t.h.idle();
    const fang = t.db.get<{ id: string; cost_usd: number }>(
      "SELECT id, cost_usd FROM sessions WHERE card_id = 'BOR-1' AND kind = 'fang'",
    );
    const runs = t.db.all<{ cost_usd: number; input_tokens: number }>(
      "SELECT cost_usd, input_tokens FROM runs WHERE session_id = ? ORDER BY rowid",
      fang?.id ?? "",
    );
    const answered = agents(t.fake, "executor").reduce((n, a) => n + a.messages.length, 0);
    // One cent per answered turn, each counted once: by the process that ran it.
    expect(fang?.cost_usd).toBeCloseTo(0.01 * answered);
    expect(runs.reduce((sum, r) => sum + r.cost_usd, 0)).toBeCloseTo(0.01 * answered);
    // The runtime's totals go on from the earlier turns, never restart from them.
    expect(runs.map((r) => r.input_tokens)).toEqual(runs.map((_, i) => 100 * (i + 1)));
  });

  it("falls back to a fresh fang with the retry brief when the runtime refuses the resume, and says so on the issue", async () => {
    const t = await drained({ refuseResume: () => true });
    await t.h.command("boros", "bite", "BOR-1");
    await t.h.idle();
    expect(t.status("BOR-1")).toBe("done");

    const [, refused, fresh, ...more] = agents(t.fake, "executor");
    expect(more).toEqual([]);
    expect(refused?.opts.resume).toBeDefined();
    expect(fresh?.opts.resume).toBeUndefined();
    expect(fresh?.opts.cwd).toBe(refused?.opts.cwd);
    expect(fresh?.opts.instructions).toContain("### Retry of a blocked card");
    expect(fresh?.messages[0]).toContain(DRAIN_REASON);
    expect(fresh?.messages[0]).toContain("Implement this card now.");
    expect(
      t.backend.comments.some((c) => c.body.includes("could not resume this card's agent session")),
    ).toBe(true);
  });

  it("resumes the fang after a crash mid-turn, with the work it left uncommitted", async () => {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/work.md": "half done\n" },
      // The heart dies during the fang's first turn: it never answers.
      hang: (opts, text) => opts.level === "executor" && text.startsWith("Implement this card now"),
    });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => agents(t.fake, "executor")[0]?.messages.length === 1);

    const h = t.restart();
    expect(await h.recover()).toEqual(["boros/BOR-1"]);
    await h.command("boros", "bite", "BOR-1");
    await h.idle();
    expect(t.status("BOR-1")).toBe("done");

    const [before, after, ...more] = agents(t.fake, "executor");
    expect(more).toEqual([]);
    expect(after?.opts.resume).toBe(`fake-${(before?.index ?? 0) + 1}`);
    expect(after?.opts.cwd).toBe(before?.opts.cwd);
    expect(after?.messages[0]).toContain(CRASH_REASON);
    expect(after?.messages[0]).toMatch(/HEAD `[0-9a-f]{40}`/);
    const branch = t.db.kvGet("branch:boros/BOR-1") ?? "";
    expect(git(t.c.repo, "show", `${branch}:notes/work.md`)).toBe("half done\n");
  });

  it("resumes the review session a restart interrupted", async () => {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/work.md": "done\n" },
      // The heart dies while the reviewer reads the change.
      hang: (opts, text) => opts.level === "investigator" && text.startsWith("Review the change now"),
    });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => agents(t.fake, "investigator")[0]?.messages.length === 1);
    expect(t.status("BOR-1")).toBe("review");

    const h = t.restart();
    await h.recover();
    await h.command("boros", "bite", "BOR-1");
    await h.idle();
    expect(t.status("BOR-1")).toBe("done");

    const [before, after, ...more] = agents(t.fake, "investigator");
    expect(more).toEqual([]);
    expect(after?.opts.resume).toBe(`fake-${(before?.index ?? 0) + 1}`);
    expect(after?.opts.cwd).toBe(before?.opts.cwd);
    expect(after?.messages[0]).toContain("boros restarted while you reviewed");
    expect(after?.messages[0]).toContain(CRASH_REASON);
    expect(t.db.all("SELECT id FROM sessions WHERE card_id = 'BOR-1' AND kind = 'chew'")).toHaveLength(1);
  });

  it("starts every checkpointed card again in the first tick after a drain restart, and the eat stays on", async () => {
    let turns = 0;
    const t = borosHeart({
      respond: (opts) => {
        if (opts.level === "investigator") return approve;
        turns++;
        return turns <= 2
          ? report("needs_decision", {
              question: "Which library?",
              options: ["a", "b"],
              recommendation: "a",
              irreversible: true,
            })
          : report("done");
      },
      // Each card writes in its own folder, so two of them can run at once.
      writes: (opts) => ({ [`notes/${opts.cwd.split("/").at(-1)}/work.md`]: "half done\n" }),
    });
    t.settings.update({ scheduler: { maxAgents: 2, updateDrainMinutes: 0 } });
    for (const id of ["BOR-1", "BOR-2", "BOR-3"])
      await t.backend.createCard(
        t.project,
        Card.parse({
          ...newCard(id, { repo: "boros", writeScope: [`notes/${id}/**`] }),
          project: "boros",
          createdAt: "2026-12-08T00:00:00Z",
          status: "ready",
        }),
      );
    await t.heart.command("boros", "eat");
    await until(() => t.status("BOR-1") === "needs_decision" && t.status("BOR-2") === "needs_decision");
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    expect(t.restartedOn).toEqual([t.c.latest()]);
    const branches = ["BOR-1", "BOR-2"].map((id) => t.db.kvGet(`branch:boros/${id}`) ?? "");

    // The new heart boots as in production: recovery and the loop start together.
    const h = t.restart();
    h.start(60 * 60 * 1000);
    await h.tick();
    h.stop();
    // Both take their slots back ahead of BOR-3, and the eat that was on is still on.
    expect(h.runningCards().sort()).toEqual(["boros/BOR-1", "boros/BOR-2"]);
    expect(t.status("BOR-3")).toBe("ready");
    expect(h.economy.eatState("boros").state).toBe("eating");
    await h.idle();
    expect([t.status("BOR-1"), t.status("BOR-2")]).toEqual(["done", "done"]);
    const fangs = t.fake.sessions.filter((s) => s.level === "executor").slice(-2);
    for (const branch of branches)
      expect(
        fangs.some((f) =>
          f.instructions.includes(`Your worktree is on the card's existing branch \`${branch}\``),
        ),
      ).toBe(true);
  });

  /** A high-risk boros card run until it awaits the user's approval, with its pushed branch's commit. */
  async function awaitingApproval() {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/a.md": "a\n" },
    });
    await t.backend.createCard(
      t.project,
      Card.parse({
        ...newCard("BOR-1", { repo: "boros", writeScope: ["notes/**"], risk: "high" }),
        project: "boros",
        createdAt: "2026-12-08T00:00:00Z",
        status: "ready",
      }),
    );
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.status("BOR-1") === "awaiting_approval");
    const branch = t.db.kvGet("branch:boros/BOR-1") ?? "";
    const pushed = () => git(t.c.repo, "ls-remote", "origin", `refs/heads/${branch}`).trim();
    return { ...t, pushed };
  }

  it("keeps a card awaiting approval across a restart, its pull request untouched; approving it merges it", async () => {
    const t = await awaitingApproval();
    expect(t.status("BOR-1")).toBe("awaiting_approval");
    const before = t.pushed();

    const h = t.restart();
    expect(await h.recover()).toEqual([]);
    expect(t.status("BOR-1")).toBe("awaiting_approval");
    expect(t.backend.prs).toEqual([expect.objectContaining({ card: "BOR-1", merged: false })]);
    expect(t.backend.prs[0]?.closed).toBeUndefined();
    expect(t.pushed()).toBe(before);
    expect(h.runner.pendingApprovals()).toEqual(["boros/BOR-1"]);

    expect(h.runner.approve("boros", "BOR-1")).toBe(true);
    await until(() => t.status("BOR-1") === "done");
    expect(t.status("BOR-1")).toBe("done");
    expect(t.backend.prs[0]?.merged).toBe(true);
    expect(h.leases()).toEqual([]);
  });

  it("leaves no running card behind when a card awaiting approval names a repository the project lost", async () => {
    const t = await awaitingApproval();
    const h = t.restart();
    h.projects.upsert({
      slug: "boros",
      name: "boros",
      repos: [{ name: "other", path: t.c.repo, github: "me/boros" }],
    });
    await h.recover();
    await h.idle();
    // Nobody could ever approve it: it is blocked with its reason.
    expect(t.status("BOR-1")).toBe("blocked");
    expect(t.backend.comments.at(-1)?.body).toContain('unknown repo "boros"');
    expect(h.runner.activeCards()).toEqual([]);
    expect(h.leases()).toEqual([]);
    expect(h.runningCards()).toEqual([]);
  });

  it("blocks a card whose merge crashes after its approval; retried with the same files, it merges without asking again", async () => {
    const t = await awaitingApproval();
    const h = t.restart();
    await h.recover();
    const checks = t.backend.checks.bind(t.backend);
    let crash = true;
    t.backend.checks = async (...args: Parameters<typeof checks>) => {
      if (crash) throw new Error("ENOSPC: no space left on device");
      return checks(...args);
    };
    expect(h.runner.approve("boros", "BOR-1")).toBe(true);
    await until(() => t.status("BOR-1") === "blocked");
    expect(t.backend.prs[0]?.merged).toBe(false);

    crash = false;
    await h.retryCard("boros", "BOR-1", "Retried by the user.");
    await h.command("boros", "bite", "BOR-1");
    await until(() => t.status("BOR-1") === "done");
    expect(t.backend.prs.at(-1)?.merged).toBe(true);
    expect(h.runner.pendingApprovals()).toEqual([]);
  });

  it("holds an approved card whose merge meets the network down after a restart, and merges it once online", async () => {
    const t = await awaitingApproval();
    let up = false;
    const h = t.restart({ probe: async () => up, probeEveryMs: 60_000 });
    await h.recover();
    const checks = t.backend.checks.bind(t.backend);
    t.backend.checks = async (...args: Parameters<typeof checks>) => {
      if (!up) throw Object.assign(new Error("getaddrinfo ENOTFOUND api.github.com"), { code: "ENOTFOUND" });
      return checks(...args);
    };
    expect(h.runner.approve("boros", "BOR-1")).toBe(true);
    await until(() => h.connectivity.isHeld("boros", "BOR-1"));
    expect(h.connectivity.isOffline()).toBe(true);
    expect(t.status("BOR-1")).not.toBe("blocked");
    expect(t.backend.prs[0]?.merged).toBe(false);

    up = true;
    await h.connectivity.check();
    await until(() => t.status("BOR-1") === "done");
    expect(t.backend.prs[0]?.merged).toBe(true);
    // Approved once: the merge never asks again.
    expect(h.runner.pendingApprovals()).toEqual([]);
    expect(h.connectivity.held()).toEqual([]);
  });

  it("updates itself when the only running cards await approval", async () => {
    const t = await awaitingApproval();
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    expect(t.restartedOn).toEqual([t.c.latest()]);
    // Nothing was checkpointed: the card did not become a retry.
    expect(t.db.kvGet("retry:boros/BOR-1") ?? "").toBe("");

    const h = t.restart();
    await h.recover();
    expect(t.status("BOR-1")).toBe("awaiting_approval");
    expect(h.runner.approve("boros", "BOR-1")).toBe(true);
    await until(() => t.status("BOR-1") === "done");
    expect(t.backend.prs[0]?.merged).toBe(true);
  });
});

describe("a card storage migration under way (FIX-48)", () => {
  function onLabels() {
    const issues = new FakeIssues();
    for (let n = 1; n <= 30; n++) {
      const issue = cardToIssue(
        Card.parse({
          ...newCard(`APP-${n}`),
          project: "app",
          status: "blocked",
          createdAt: "2026-12-05T00:00:00Z",
        }),
      );
      issues.seedIssue("me/app", { title: issue.title, body: issue.body, labels: issue.labels });
    }
    const gh: GitHub = Object.assign(Object.create(GitHub.prototype) as GitHub, { issues });
    let now = new Date("2026-12-08T10:00:00Z");
    const env = setup({ respond: () => "ok" }, undefined, {
      backend: new GitHubBackend(async () => gh),
      now: () => now,
    });
    return { ...env, issues, advance: (ms: number) => (now = new Date(now.getTime() + ms)) };
  }

  it("answers status and eat while it runs, and shows its progress", async () => {
    const t = onLabels();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    t.issues.beforeBatch = () => gate;

    expect(await t.heart.command("app", "rattle")).toContain(
      "- moving cards to GitHub fields: 0/30 moved, 0 failed",
    );
    expect(await t.heart.command("app", "eat")).toContain("Eating app");
    expect(await t.heart.command(null, "rattle")).toContain("0/30 moved");
    expect(t.heart.cardMigrations()).toMatchObject([{ project: "app", total: 30, done: 0 }]);

    release();
    await expect.poll(() => t.heart.cardMigrations()).toEqual([]);
    expect(await t.heart.command("app", "rattle")).not.toContain("moving cards");
  });

  it("shows why cards failed and retries them from the tick when due", async () => {
    const t = onLabels();
    t.issues.beforeBatch = async () => {
      throw new Error("502 Bad Gateway");
    };
    await t.heart.command("app", "rattle");
    await expect.poll(() => t.heart.cardMigrations()[0]?.retryAt).toBe("2026-12-08T10:01:00.000Z");
    const status = await t.heart.command("app", "rattle");
    expect(status).toContain("0/30 moved, 30 failed, retrying in 1 min");
    expect(status).toContain("APP-1: 502 Bad Gateway");

    t.issues.beforeBatch = null;
    t.advance(2 * 60 * 1000);
    await t.heart.tick();
    await expect.poll(() => t.heart.cardMigrations()).toEqual([]);
    expect(t.issues.labels.get("me/app")?.size).toBe(0);
  });
});

describe("a fang that makes no progress (HEART-66)", () => {
  /** A heart with a clock the test moves for retries, APP-1 ready, and a stall time of 120 ms. */
  async function stalling(script: FakeScript) {
    let clock = new Date("2026-12-08T10:00:00.000Z");
    const env = setup(script, undefined, { now: () => clock });
    env.settings.update({ cards: { stallMinutes: 0.002 } });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-08T00:00:00Z", status: "ready" }),
    );
    const bite = async () => {
      await env.heart.command("app", "bite", "APP-1");
      await env.heart.idle();
    };
    const later = async (ms: number) => {
      clock = new Date(clock.getTime() + ms);
      await env.heart.tick();
    };
    const status = () => env.backend.cards.get("app/APP-1")?.status;
    const fangs = () => env.fake.sessions.filter((o) => o.level === "executor");
    const interrupts = () =>
      env.fake.sessions.flatMap((o, i) => (o.level === "executor" ? [env.fake.interrupts[i] ?? 0] : []));
    return { ...env, project, bite, later, status, fangs, interrupts };
  }

  it("nudges a stalled fang once, and the card goes on to finish", async () => {
    const heard: string[] = [];
    const t = await stalling({
      respond: (opts, text) => {
        if (opts.level === "investigator") return approve;
        heard.push(text);
        return report("done");
      },
      hang: (opts, _text, turn) => opts.level === "executor" && turn === 0,
      writes: { "src/a.ts": "a\n" },
    });
    await t.bite();
    expect(t.status()).toBe("done");
    expect(t.interrupts()).toEqual([1]);
    expect(heard).toHaveLength(1);
    expect(heard[0]).toContain("boros saw no progress from you");
  });

  it("checkpoints a fang that stays stalled after the nudge, frees its slot and resumes it on its branch", async () => {
    const kept: boolean[] = [];
    const t = await stalling({
      respond: (opts) => {
        if (opts.level === "investigator") return approve;
        if (t.fake.sessions.indexOf(opts) === firstFang) return "still working";
        kept.push(existsSync(join(opts.cwd, "src/first.ts")));
        return report("done");
      },
      // The first fang answers its first turn without a report, then hangs and ignores every interrupt.
      hang: (opts, _text, turn) =>
        opts.level === "executor" && t.fake.sessions.indexOf(opts) === firstFang && turn >= 1
          ? "ignoreInterrupt"
          : false,
      writes: (opts): Record<string, string> =>
        t.fake.sessions.indexOf(opts) === firstFang ? { "src/first.ts": "first\n" } : {},
    });
    // The fake's first session of this heart that is a fang: none has started yet.
    const firstFang = t.fake.sessions.length;
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.heart.runner.activeCards()).toEqual([]);
    expect(t.heart.recovery.get("app", "APP-1")?.cause).toBe("stalled");
    const stop = t.backend.comments.filter((c) => c.card === "APP-1").at(-1)?.body ?? "";
    expect(stop).toContain("**Cause:** `stalled`");
    expect(stop).toContain("no progress");

    await t.later(10_000);
    expect(t.status()).toBe("ready");
    kept.length = 0;
    await t.bite();
    expect(t.status()).toBe("done");
    const brief = t.fangs().at(-1)?.instructions ?? "";
    expect(brief).toContain("Your worktree is on the card's existing branch");
    expect(brief).toContain("**Cause:** `stalled`");
    expect(kept[0]).toBe(true);
  });

  it("never counts a quota pause as a stall", async () => {
    let refusals = 1;
    const t = await stalling({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      quota: (opts) =>
        opts.level === "executor" && refusals-- > 0
          ? { resetsAt: new Date(Date.now() + 3_600_000).toISOString() }
          : undefined,
      writes: { "src/a.ts": "a\n" },
    });
    // The pause lasts 600 ms, five times the stall time.
    t.settings.update({ feast: { quotaRetryMinutes: 0.01 } });
    await t.bite();
    expect(t.status()).toBe("done");
    expect(t.interrupts()).toEqual([0]);
  });

  it("never counts a turn waiting on a used-up quota window as a stall", async () => {
    const t = await stalling({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      // The runtime waits 600 ms, five times the stall time, on a window at 100% before it answers.
      quotaWait: (opts, _text, turn) => (opts.level === "executor" && turn === 0 ? 600 : undefined),
      writes: { "src/a.ts": "a\n" },
    });
    await t.bite();
    expect(t.status()).toBe("done");
    expect(t.interrupts()).toEqual([0]);
  });

  it("never counts CI checks or a merge that take longer than the stall time as a stall", async () => {
    const t = await stalling({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/a.ts": "a\n" },
    });
    // Each wait lasts 600 ms, five times the stall time.
    const waits: string[] = [];
    const checks = t.backend.checks.bind(t.backend);
    t.backend.checks = async () => {
      await new Promise((r) => setTimeout(r, 600));
      waits.push("checks");
      return checks();
    };
    const merge = t.backend.merge.bind(t.backend);
    t.backend.merge = async (...args: Parameters<MemoryBackend["merge"]>) => {
      await new Promise((r) => setTimeout(r, 600));
      waits.push("merge");
      return merge(...args);
    };
    await t.bite();
    expect(waits).toContain("checks");
    expect(waits).toContain("merge");
    expect(t.status()).toBe("done");
    expect(t.backend.prs[0]?.merged).toBe(true);
    expect(t.interrupts()).toEqual([0]);
    expect(t.heart.recovery.get("app", "APP-1")?.cause).not.toBe("stalled");
  });

  it("never counts a question waiting for the user as a stall", async () => {
    let asked = false;
    const t = await stalling({
      respond: (opts) => {
        if (opts.level === "investigator") return approve;
        if (asked) return report("done");
        asked = true;
        return report("needs_decision", {
          question: "Drop the table?",
          options: ["yes", "no"],
          irreversible: true,
        });
      },
      writes: { "src/a.ts": "a\n" },
    });
    void t.heart.command("app", "bite", "APP-1");
    await until(() => t.status() === "needs_decision");
    await new Promise((r) => setTimeout(r, 500));
    expect(t.status()).toBe("needs_decision");
    const fang = t.heart.sessions.list("app").find((s) => s.kind === "fang");
    await t.heart.chat(fang?.id ?? "", "no");
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.interrupts()).toEqual([0]);
  });
});

describe("the board's cards never wait on GitHub (FIX-59)", () => {
  /** A heart on an injected clock, its app, and the card.updated messages the live socket would send. */
  function board() {
    let now = new Date("2026-12-08T10:00:00Z");
    const env = setup({ respond: () => report("done") }, undefined, { now: () => now });
    env.settings.update({ github: { reconcileSeconds: 60 } });
    const { app } = createApp({
      heart: env.heart,
      settings: env.settings,
      passkeys: {} as never,
      uiDist: join(env.code, "no-ui"),
      settingsRepo: env.code,
      authDisabled: true,
    });
    const updated: string[] = [];
    env.heart.hub.subscribe("*", (m) => {
      if (m.type === "card.updated") updated.push(`${m.cardId} ${m.status}`);
    });
    const list = env.backend.listCards.bind(env.backend);
    const seed = (id: string, status: Card["status"] = "ready") =>
      env.backend.createCard(
        env.heart.projects.get("app"),
        Card.parse({ ...newCard(id), project: "app", status, createdAt: "2026-12-08T00:00:00Z" }),
      );
    const get = async () => {
      const r = await app.request("/api/projects/app/cards");
      return { status: r.status, body: (await r.json()) as Card[] };
    };
    const ids = async () => (await get()).body.map((c) => c.id);
    /** Holds every listing until released, as a slow or rate-limited GitHub does. */
    const slow = () => {
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let asked = 0;
      env.backend.listCards = async (project) => {
        asked += 1;
        await gate;
        return list(project);
      };
      return { release: () => release(), asked: () => asked };
    };
    return {
      ...env,
      seed,
      get,
      ids,
      slow,
      updated,
      list,
      advance: (seconds: number) => {
        now = new Date(now.getTime() + seconds * 1000);
      },
    };
  }

  it("answers from a warm cache in under 300 ms while GitHub has not answered", async () => {
    const t = board();
    await t.seed("APP-1");
    await t.ids();
    const github = t.slow();
    t.advance(60);
    const started = performance.now();
    expect(await t.ids()).toEqual(["APP-1"]);
    expect(performance.now() - started).toBeLessThan(300);
    expect(github.asked()).toBe(1);
    github.release();
  });

  it("calls GitHub in no way between two reconciles", async () => {
    const t = board();
    await t.seed("APP-1");
    await t.ids();
    const github = t.slow();
    expect(await t.ids()).toEqual(["APP-1"]);
    expect(github.asked()).toBe(0);
  });

  it("answers the last known board while GitHub is rate-limited", async () => {
    const t = board();
    await t.seed("APP-1");
    await t.ids();
    t.backend.listCards = async () => {
      throw new Error("API rate limit exceeded");
    };
    t.advance(60);
    expect(await t.ids()).toEqual(["APP-1"]);
  });

  it("tells the live socket what changed on GitHub once the background reconcile ends", async () => {
    const t = board();
    await t.seed("APP-1");
    await t.seed("APP-2");
    await t.seed("APP-3");
    await t.ids();
    t.updated.length = 0;
    const moved = t.backend.cards.get("app/APP-1");
    t.backend.cards.set("app/APP-1", { ...(moved as Card), status: "done" });
    t.backend.cards.delete("app/APP-2");
    await t.seed("APP-4");
    const github = t.slow();
    t.advance(60);
    expect(await t.ids()).toEqual(["APP-1", "APP-2", "APP-3"]);
    expect(t.updated).toEqual([]);
    github.release();
    await until(() => t.updated.length === 3);
    expect(t.updated.sort()).toEqual(["APP-1 done", "APP-2 cancelled", "APP-4 ready"]);
    expect(await t.ids()).toEqual(["APP-1", "APP-3", "APP-4"]);
  });

  it("says nothing to the live socket when a reconcile finds no change", async () => {
    const t = board();
    await t.seed("APP-1");
    await t.ids();
    t.updated.length = 0;
    t.advance(60);
    await t.heart.cards(t.heart.projects.get("app"));
    expect(t.updated).toEqual([]);
  });

  it("waits for the first listing when nothing is cached yet", async () => {
    const t = board();
    await t.seed("APP-1");
    const github = t.slow();
    let answered = false;
    const first = t.ids().then((ids) => {
      answered = true;
      return ids;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(answered).toBe(false);
    github.release();
    expect(await first).toEqual(["APP-1"]);
  });

  it("answers an error, not an empty board, when the first listing failed", async () => {
    const t = board();
    t.backend.listCards = async () => {
      throw new Error("API rate limit exceeded");
    };
    expect((await t.get()).status).toBe(500);
    // Still no listing before the next interval: still no empty board.
    expect((await t.get()).status).toBe(500);
  });

  it("does not wait on GitHub for a project already listed with no cards", async () => {
    const t = board();
    expect(await t.ids()).toEqual([]);
    const github = t.slow();
    t.advance(60);
    expect(await t.ids()).toEqual([]);
    github.release();
  });
});

describe("losing the internet (FIX-77)", () => {
  const down = () => Object.assign(new Error("getaddrinfo ENOTFOUND api.github.com"), { code: "ENOTFOUND" });
  const GITHUB_CALLS = [
    "listCards",
    "setStatus",
    "updateCard",
    "comment",
    "openPullRequest",
    "checks",
    "merge",
  ] as const;

  /**
   * A heart whose fake runtime and fake GitHub both fail with network errors while `net.up` is false. With
   * `cutOnFirstTurn`, the network drops during the first turn of that level's agent (fang or reviewer).
   */
  function offlineHeart(opts: { cutOnFirstTurn?: "executor" | "investigator" } = {}) {
    const net = { up: true, cut: false };
    const probe = { up: () => net.up };
    const env = setup(
      {
        respond: (o) => (o.level === "investigator" ? approve : report("done")),
        writes: { "src/a.ts": "a\n" },
        network: (o) => {
          if (o.level === opts.cutOnFirstTurn && !net.cut) {
            net.cut = true;
            net.up = false;
          }
          return !net.up;
        },
      },
      undefined,
      { connectivity: { probe: async () => probe.up(), probeEveryMs: 60_000 } },
    );
    for (const name of GITHUB_CALLS) {
      const real = (env.backend[name] as unknown as (...a: unknown[]) => Promise<unknown>).bind(env.backend);
      Object.assign(env.backend, {
        [name]: async (...a: unknown[]) => {
          if (!net.up) throw down();
          return real(...a);
        },
      });
    }
    const project = env.heart.projects.get("app");
    const add = (id: string, extra: Partial<Card> = {}) =>
      env.backend.createCard(
        project,
        Card.parse({
          ...newCard(id),
          project: "app",
          createdAt: "2026-12-08T00:00:00Z",
          status: "ready",
          ...extra,
        }),
      );
    const status = (id: string) => env.backend.cards.get(`app/${id}`)?.status;
    const events = (event: string) => env.heart.notifier.list().filter((n) => n.event === event);
    const executors = () => env.fake.sessions.filter((o) => o.level === "executor");
    return { ...env, net, project, add, status, events, executors };
  }

  it("holds a running card while offline, starts nothing new and notifies once", async () => {
    const t = offlineHeart({ cutOnFirstTurn: "executor" });
    await t.add("APP-1");
    await t.add("APP-2", { writeScope: ["lib/**"] });
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.connectivity.isHeld("app", "APP-1"));

    expect(t.heart.connectivity.isOffline()).toBe(true);
    expect(await t.heart.command("app", "bite", "APP-2")).toContain("Offline since");
    await t.heart.command("app", "eat");
    await t.heart.tick();
    await t.heart.tick();
    expect(t.executors()).toHaveLength(1);
    expect(t.heart.runningCards()).toEqual(["app/APP-1"]);
    expect(t.heart.connectivity.held()).toEqual([{ project: "app", card: "APP-1" }]);
    expect(t.status("APP-1")).toBe("in_progress");
    expect(t.status("APP-2")).toBe("ready");
    const offline = t.events("machine.problem");
    expect(offline).toHaveLength(1);
    expect(offline[0]?.title).toMatch(/^boros is offline since \d\d:\d\d$/);
    expect(t.events("card.blocked")).toEqual([]);
    expect(t.events("heart.problem")).toEqual([]);
  });

  it("resumes the held card in its session when the network returns, with one back-online notification", async () => {
    const t = offlineHeart({ cutOnFirstTurn: "executor" });
    await t.add("APP-1");
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.connectivity.isHeld("app", "APP-1"));
    const fang = t.db.get<{ id: string }>(
      "SELECT id FROM sessions WHERE card_id = 'APP-1' AND kind = 'fang'",
    );
    expect(chatSays(t.heart, fang?.id ?? "", "Held: boros is offline")).toBe(true);

    t.net.up = true;
    expect(await t.heart.connectivity.check()).toBe(true);
    await t.heart.idle();

    expect(t.status("APP-1")).toBe("done");
    // The same fang session, sent the same message again: never a fresh one.
    expect(t.executors()).toHaveLength(1);
    const sent = t.fake.messages.filter(
      (m) => m.session === t.fake.sessions.indexOf(t.executors()[0] as never),
    );
    expect(sent.map((m) => m.text.startsWith("Implement this card now"))).toEqual([true, true]);
    expect(t.heart.connectivity.held()).toEqual([]);
    // One offline and one back-online notification. Both may share a millisecond, so their order is not asserted.
    const notes = t.events("machine.problem");
    expect(notes.filter((n) => /offline since/.test(n.title))).toHaveLength(1);
    const back = notes.filter((n) => n.title === "boros is back online");
    expect(back).toHaveLength(1);
    expect(notes).toHaveLength(2);
    expect(back[0]?.body).toMatch(/^Offline for /);
  });

  it("queues GitHub writes made while offline and applies them in order once online", async () => {
    const t = offlineHeart();
    await t.add("APP-1");
    await t.heart.cards(t.project);
    const comments = t.backend.comments.length;
    t.net.up = false;
    // The first failed GitHub call finds boros offline.
    await t.heart.reportProblem(down(), "card reconcile of app");
    await t.heart.editCard("app", "APP-1", { title: "Renamed offline" });
    expect(t.backend.cards.get("app/APP-1")?.title).toBe("Card APP-1");
    expect((await t.heart.cards(t.project)).find((c) => c.id === "APP-1")?.title).toBe("Renamed offline");
    expect(t.heart.connectivity.queued().map((w) => w.kind)).toEqual(["updateCard", "comment"]);

    t.net.up = true;
    await t.heart.connectivity.check();
    expect(t.backend.cards.get("app/APP-1")?.title).toBe("Renamed offline");
    expect(t.backend.comments.slice(comments).map((c) => c.body)).toEqual(["edited by the user: title"]);
    expect(t.heart.connectivity.queued()).toEqual([]);
    expect(t.events("machine.problem").find((n) => n.title === "boros is back online")?.body).toContain(
      "2 queued GitHub write(s) applied in order",
    );
  });

  it("sends no problem notification for each failed reconcile while offline", async () => {
    const t = offlineHeart();
    await t.add("APP-1");
    await t.heart.cards(t.project);
    t.net.up = false;
    for (let i = 0; i < 5; i++) {
      await t.heart.boardCards(t.project);
      await t.heart.tick();
      await t.heart.reportProblem(down(), "card reconcile of app");
    }
    expect(t.events("heart.problem")).toEqual([]);
    expect(t.events("machine.problem")).toHaveLength(1);
    expect([...t.backend.cards.values()].filter((c) => c.id.startsWith("FIX-"))).toEqual([]);
  });

  it("keeps the held cards across a restart during the outage and resumes them once online", async () => {
    const t = offlineHeart({ cutOnFirstTurn: "executor" });
    await t.add("APP-1");
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.connectivity.isHeld("app", "APP-1"));

    // The heart restarts while still offline.
    const again = new Heart({
      paths: t.paths,
      db: t.db,
      settings: t.settings,
      backend: t.backend,
      adapters: { fake: t.fake },
      signals: () => ({ cpu: 0.1, memory: 0.1, rateLimitedRecently: false, mergeQueue: 0, freeDiskGb: 100 }),
      quotaMarginMs: 0,
      checksPollMs: 1,
      agentTempDirs: [],
      update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
      connectivity: { probe: async () => t.net.up, probeEveryMs: 60_000 },
    });
    heart?.stop();
    heart = again;
    again.projects.upsert({ slug: "app", name: "App", repos: t.project.repos });
    expect(await again.recover()).toEqual([]);
    expect(again.connectivity.isOffline()).toBe(true);
    expect(again.connectivity.held()).toEqual([{ project: "app", card: "APP-1" }]);
    expect(t.status("APP-1")).toBe("in_progress");
    await again.tick();
    expect(again.runningCards()).toEqual([]);
    expect(t.events("card.handoff")).toEqual([]);

    t.net.up = true;
    await again.connectivity.check();
    await until(() => again.runningCards().length === 0 && t.status("APP-1") === "done");
    await again.idle();
    expect(t.status("APP-1")).toBe("done");
    const [before, after, ...more] = t.executors();
    expect(more).toEqual([]);
    expect(after?.resume).toBeDefined();
    expect(after?.cwd).toBe(before?.cwd);
    expect(again.connectivity.held()).toEqual([]);
  });

  it("holds a card whose run step fails offline, keeps its worktree, and resumes its fang session once online", async () => {
    const t = offlineHeart();
    // The fang finishes its turn, then the network drops before the pull request is opened.
    const open = t.backend.openPullRequest.bind(t.backend);
    let dropped = false;
    t.backend.openPullRequest = async (...args: Parameters<typeof open>) => {
      if (!dropped) {
        dropped = true;
        t.net.up = false;
      }
      return open(...args);
    };
    await t.add("APP-1");
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.connectivity.isHeld("app", "APP-1") && t.heart.runningCards().length === 0);

    expect(t.heart.connectivity.isOffline()).toBe(true);
    expect(t.status("APP-1")).toBe("in_progress");
    expect(t.events("card.blocked")).toEqual([]);
    const worktree = t.executors()[0]?.cwd ?? "";
    expect(existsSync(join(worktree, "src/a.ts"))).toBe(true);
    expect(t.db.kvGet("interrupted:app/APP-1")).toBe("1");
    const fang = t.db.get<{ id: string; state: string }>(
      "SELECT id, state FROM sessions WHERE card_id = 'APP-1' AND kind = 'fang'",
    );
    expect(fang?.state).toBe("ended");
    expect(chatSays(t.heart, fang?.id ?? "", "Held: boros is offline")).toBe(true);
    // Still held while offline: a tick starts nothing.
    await t.heart.tick();
    expect(t.heart.runningCards()).toEqual([]);

    t.net.up = true;
    await t.heart.connectivity.check();
    await until(() => t.status("APP-1") === "done");
    await t.heart.idle();
    expect(t.status("APP-1")).toBe("done");
    const [before, after, ...more] = t.executors();
    expect(more).toEqual([]);
    expect(after?.cwd).toBe(before?.cwd);
    expect(after?.resume).toBeDefined();
    expect(
      t.fake.messages.find((m) => m.session === t.fake.sessions.indexOf(after as never))?.text,
    ).toContain(OFFLINE_REASON);
    expect(t.db.all("SELECT id FROM sessions WHERE card_id = 'APP-1' AND kind = 'fang'")).toHaveLength(1);
    expect(t.heart.connectivity.held()).toEqual([]);
  });

  it("holds a review whose turn fails offline instead of counting it as a verdict, and resumes it once online", async () => {
    // The network drops during the reviewer's first turn.
    const t = offlineHeart({ cutOnFirstTurn: "investigator" });
    await t.add("APP-1");
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.connectivity.isHeld("app", "APP-1"));
    expect(t.status("APP-1")).not.toBe("blocked");
    const chew = t.db.get<{ id: string }>(
      "SELECT id FROM sessions WHERE card_id = 'APP-1' AND kind = 'chew'",
    );
    expect(chatSays(t.heart, chew?.id ?? "", "Held: boros is offline")).toBe(true);

    t.net.up = true;
    await t.heart.connectivity.check();
    await t.heart.idle();
    expect(t.status("APP-1")).toBe("done");
    // One reviewer, one review round: the failed turn was sent again, never taken as a "changes" verdict.
    const reviewers = t.fake.sessions.filter((o) => o.level === "investigator");
    expect(reviewers).toHaveLength(1);
    expect(t.executors()).toHaveLength(1);
    expect(chatSays(t.heart, chew?.id ?? "", "did not produce a verdict")).toBe(false);
  });

  it("shows offline since HH:MM in the status, the head's facts and the apps", async () => {
    const t = offlineHeart();
    t.net.up = false;
    await t.heart.reportProblem(down(), "github");
    expect(await t.heart.command("app", "rattle")).toMatch(/Offline since \d\d:\d\d/);
    const res = await createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: {} as never,
      uiDist: join(t.root, "no-ui"),
      settingsRepo: t.paths.settingsRepo,
      authDisabled: true,
    }).app.request("/api/connectivity");
    const body = (await res.json()) as { offlineSince: string | null; offlineSinceClock: string | null };
    expect(body.offlineSince).not.toBeNull();
    expect(body.offlineSinceClock).toMatch(/^\d\d:\d\d$/);
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "status?");
    await until(() => t.fake.messages.length > 0);
    const input = t.fake.messages.at(-1)?.text ?? "";
    expect(input).toMatch(/Offline since \d\d:\d\d/);
  });

  it("keeps the quota windows across an outage", async () => {
    const t = offlineHeart();
    t.heart.usage.onRateLimit("fake", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: 0.42,
      resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
      rejected: false,
      source: "test",
    });
    const before = JSON.stringify(t.heart.usage.all());
    t.net.up = false;
    await t.heart.reportProblem(down(), "github");
    await t.heart.tick();
    t.net.up = true;
    await t.heart.connectivity.check();
    await t.heart.tick();
    expect(JSON.stringify(t.heart.usage.all())).toBe(before);
  });
});

describe("routing on the AI list (ADR 0031)", () => {
  const caps = {
    toolUse: true,
    contextWindow: 200_000,
    reasoning: true,
    sandbox: true,
    web: true,
    resume: true,
  };
  const fakeAi = (id: string, family: string, roles: Array<"fang" | "chew">) => ({
    id,
    runtime: "fake" as const,
    model: id,
    family,
    authKind: "local" as const,
    capabilities: caps,
    roles,
    riskCeiling: "high" as const,
  });

  function routed(script: FakeScript, ais: ReturnType<typeof fakeAi>[]) {
    const t = setup({
      respond: (opts, text) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        return script.respond?.(opts, text, 0) ?? report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
      ...(script.unavailable ? { unavailable: script.unavailable } : {}),
      ...(script.fail ? { fail: script.fail } : {}),
    });
    t.settings.update({ ais: [...ais, ...t.settings.get().ais] });
    return t;
  }

  it("moves the fang to the next AI when its AI's login fails, and says so on the card's issue", async () => {
    const t = routed({ unavailable: (opts) => (opts.model === "fang-a" ? "auth" : undefined) }, [
      fakeAi("fang-a", "fakes", ["fang"]),
      fakeAi("fang-b", "fakes", ["fang"]),
    ]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    const fangs = t.fake.sessions.filter((o) => o.level === "executor").map((o) => o.model);
    expect(fangs).toEqual(["fang-a", "fang-b"]);
    const switched = t.backend.comments.find((c) => c.body.includes("switched this card's agent"));
    expect(switched?.body).toContain("`fang-a`");
    expect(switched?.body).toContain("`fang-b`");
    expect(t.heart.sessions.cooldowns.cooling("fang-a")).toBe(true);
  });

  it("keeps the fang's AI when a turn fails on its merits", async () => {
    let failures = 1;
    const t = routed(
      { fail: (opts) => (opts.level === "executor" && failures-- > 0 ? "3 tests failed" : undefined) },
      [fakeAi("fang-a", "fakes", ["fang"]), fakeAi("fang-b", "fakes", ["fang"])],
    );
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.fake.sessions.filter((o) => o.level === "executor").map((o) => o.model)).toEqual(["fang-a"]);
    expect(t.backend.comments.some((c) => c.body.includes("switched this card's"))).toBe(false);
  });

  it("gives the review to another family than the fang's", async () => {
    const t = routed({}, [
      fakeAi("fang-a", "fakes", ["fang"]),
      fakeAi("chew-same", "fakes", ["chew"]),
      fakeAi("chew-other", "others", ["chew"]),
    ]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.fake.sessions.filter((o) => o.level === "investigator").map((o) => o.model)).toContain(
      "chew-other",
    );
    expect(t.fake.sessions.some((o) => o.model === "chew-same")).toBe(false);
    expect(t.backend.comments.some((c) => c.body.includes("same-family review"))).toBe(false);
  });

  it("reviews in the same family when no other is eligible, and the review comment says so", async () => {
    // The family of the setup's own fake AIs too: no reviewer of another family is left.
    const t = routed({}, [fakeAi("fang-a", "fake", ["fang"]), fakeAi("chew-same", "fake", ["chew"])]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.fake.sessions.filter((o) => o.level === "investigator").map((o) => o.model)).toContain(
      "chew-same",
    );
    const comment = t.backend.comments.find(
      (c) => c.card === "APP-1" && c.body.includes("same-family review"),
    );
    expect(comment?.body).toContain("`chew-same`");
  });
});

describe("quota without probes (HEART-14)", () => {
  const T0 = Date.parse("2026-12-09T10:00:00Z");
  const iso = (ms: number) => new Date(ms).toISOString();

  function readerSetup(reading: FakeScript["quotaReading"]) {
    let clock = T0;
    const t = setup({ quotaReading: reading }, undefined, { now: () => new Date(clock) });
    // A used-up session window, read at T0, and an eat paused for it.
    t.heart.usage.onRateLimit("fake", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: 1,
      resetsAt: iso(T0 + 3 * 3_600_000),
      rejected: false,
      source: "test",
    });
    t.heart.economy.setEat("app", "paused", "usage");
    return {
      ...t,
      advance: (ms: number) => {
        clock += ms;
      },
    };
  }

  const laterWindow = (): QuotaReading => ({
    session: { usedPct: 5, windowMinutes: 300, resetsAt: iso(T0 + 8 * 3_600_000) },
    weekly: null,
  });

  it("updates the usage and fires usage.reset from the reader when the stored reading is older than 5 minutes", async () => {
    const t = readerSetup(laterWindow);
    t.advance(6 * 60_000);
    await t.heart.tick();
    expect(t.fake.quotaReads).toBe(1);
    expect(t.heart.usage.get("fake").session.usedPct).toBe(5);
    expect(t.heart.notifier.list().filter((n) => n.event === "usage.reset")).toHaveLength(1);
    expect(t.fake.sessions).toHaveLength(0);
  });

  it("does not read again while the stored reading is younger than 5 minutes", async () => {
    const t = readerSetup(laterWindow);
    t.advance(2 * 60_000);
    await t.heart.tick();
    expect(t.fake.quotaReads).toBe(0);
  });

  it("does not read when no eat is paused for quota", async () => {
    const t = readerSetup(laterWindow);
    t.heart.economy.setEat("app", "idle", null);
    t.advance(10 * 60_000);
    await t.heart.tick();
    expect(t.fake.quotaReads).toBe(0);
  });

  it("keeps the reading, logs the runtime and the cause, and goes on when the reader fails", async () => {
    const t = readerSetup(() => {
      throw new Error("codex: command not found");
    });
    t.advance(6 * 60_000);
    await t.heart.tick();
    expect(t.heart.usage.get("fake").session.usedPct).toBe(100);
    expect(t.logged.some((l) => l.includes("fake") && l.includes("codex: command not found"))).toBe(true);
    expect(t.heart.notifier.list().filter((n) => n.event === "usage.reset")).toHaveLength(0);
  });

  it("tries a failing reader once per 5 minutes, not on every tick", async () => {
    const t = readerSetup(() => {
      throw new Error("codex: command not found");
    });
    t.advance(6 * 60_000);
    await t.heart.tick();
    t.advance(10_000);
    await t.heart.tick();
    expect(t.fake.quotaReads).toBe(1);
    t.advance(5 * 60_000);
    await t.heart.tick();
    expect(t.fake.quotaReads).toBe(2);
  });

  it("reads once when the heart boots, without starting a turn", async () => {
    const t = readerSetup(laterWindow);
    t.heart.start(1_000_000);
    for (let i = 0; i < 200 && t.fake.quotaReads === 0; i++) await new Promise((r) => setTimeout(r, 10));
    t.heart.stop();
    expect(t.fake.quotaReads).toBeGreaterThanOrEqual(1);
    expect(t.heart.usage.get("fake").session.usedPct).toBe(5);
    expect(t.fake.sessions).toHaveLength(0);
  });
});

describe("quota readings that expire or belong to an old plan (FIX-90)", () => {
  const sessionReading = (utilization: number, resetsAt: string) => ({
    type: "rate_limit" as const,
    window: "session" as const,
    windowMinutes: 300,
    utilization,
    resetsAt,
    rejected: false,
    source: "test",
  });

  it("clears the runtime's readings and notes it in the digest when the plan changes in Settings", async () => {
    const t = setup({});
    t.heart.usage.onRateLimit("fake", sessionReading(0.6, new Date(Date.now() + 3_600_000).toISOString()));
    await t.heart.tick();
    expect(t.heart.usage.get("fake").session.usedPct).toBe(60);

    t.settings.update({ runtimes: { fake: { plan: "team" } } });
    await t.heart.tick();
    expect(t.heart.usage.get("fake").session.usedPct).toBeNull();
    const note = (await t.heart.digest.view("app")).items.find((i) => i.kind === "note");
    expect(note?.title).toBe("fake: plan or limits changed");
    expect(note?.detail).toContain("the plan changed in Settings from unset to team");
  });

  it("shows a window whose reading expired as unknown since its reset, in the head's status file and the digest", async () => {
    let now = Date.parse("2026-12-05T13:30:00Z");
    const t = setup({}, undefined, { now: () => new Date(now) });
    t.heart.usage.onRateLimit("fake", sessionReading(0.6, "2026-12-05T14:00:00.000Z"));
    now += 31 * 60_000;
    await t.heart.status.write(t.heart.projects.get("app"));
    const cards = readFileSync(join(t.heart.status.dir("app"), "cards.md"), "utf8");
    expect(cards).toContain("Quota: fake session unknown since 2026-12-05T14:00:00.000Z, weekly unknown");
    expect((await t.heart.digest.view("app")).quota[0]).toBe(
      "fake session unknown since 2026-12-05T14:00:00.000Z, weekly unknown",
    );
  });
});
