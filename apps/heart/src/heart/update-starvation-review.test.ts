import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  approve,
  git,
  type HeartUpdate,
  newCard,
  replaceHeart,
  report,
  setup,
  stopHeart,
  until,
} from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import type { CardsBackend } from "../core/backend";
import { Heart } from "../heart";
import { reviewsAtGate } from "../pipeline/runner/reviewing";
import type { StartOptions } from "../runtimes/types";

afterEach(stopHeart);

/** Real git behind a heart: waits get room on a loaded machine (FIX-127). */
const WAIT = 120_000;
const SLOW = { timeout: 240_000 };

/** A reviewer's verdict asking for one change with evidence: it starts the verifier (ADR 0048). */
const changes = `\`\`\`boros-verdict\n${JSON.stringify({
  verdict: "changes",
  findings: [
    { severity: "blocking", file: "notes/a.md", summary: "a bug", evidence: "notes/a.md:1 shows a bug" },
  ],
})}\n\`\`\``;
const confirmed = `\`\`\`boros-verification\n${JSON.stringify({
  findings: [{ finding: 1, confirmed: true, why: "notes/a.md:1 has it" }],
})}\n\`\`\``;
const isVerifier = (o: StartOptions) => o.instructions.includes("You are the boros review verifier");
const isReview = (o: StartOptions, text: string) =>
  o.level === "investigator" && !isVerifier(o) && text.startsWith("Review the change");

/** boros's own checkout, cloned from a bare origin: each squash merge of a boros card adds one commit to main. */
function borosCheckout() {
  const root = tempDir("update-starvation");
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

/**
 * A heart whose own project is `boros` running BOR-1, whose first review asks for a change. `closeAt` says where the
 * turn gate closes, as a self-update past `scheduler.updateMaxWaitMinutes` closes it: before the first review round,
 * or before the fix turn that answers it.
 */
function reviewAtGate(closeAt: "round" | "fix") {
  const c = borosCheckout();
  const restartedOn: string[] = [];
  const s = { reviews: 0, fixes: 0, fangDone: false, verified: false };
  const env = setup(
    {
      respond: (opts, text) => {
        if (isVerifier(opts)) {
          s.verified = true;
          return confirmed;
        }
        if (isReview(opts, text)) return s.reviews++ === 0 ? changes : approve;
        if (opts.level === "investigator") return approve;
        if (text.includes("a bug")) s.fixes++;
        s.fangDone = true;
        return report("done");
      },
      writes: { "notes/a.md": "a\n" },
    },
    undefined,
    {
      repoDir: c.repo,
      update: {
        restart: () => restartedOn.push(c.head()),
        smoke: async () => ({ ok: true, output: "" }),
        install: async () => ({ ok: true, output: "" }),
        build: async () => ({ ok: true, output: "" }),
        settleEveryMs: 0,
      } satisfies HeartUpdate,
    },
  );
  env.settings.update({ scheduler: { updateBatchMinutes: 0 }, quality: { approvalRisks: [] } });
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
  // The gate closes at the first gate the run reaches past the chosen point: the self-update's own closing (Updater,
  // past its limit) is covered in updater.test.ts; here the review must wait at it.
  const runner = env.heart.runner;
  const atTurnGate = runner.atTurnGate.bind(runner);
  let closed = false;
  runner.atTurnGate = () => {
    const due = closeAt === "round" ? s.fangDone : s.verified;
    if (due && !closed) {
      closed = true;
      runner.parkTurns(60 * 60_000);
    }
    return atTurnGate();
  };
  const status = (id: string) => env.backend.cards.get(`boros/${id}`)?.status;
  /** The heart that boots after the restart: same state, same checkout. */
  const restart = () => {
    const again = new Heart({
      paths: env.paths,
      db: env.db,
      settings: env.settings,
      backend: env.backend,
      adapters: { fake: env.fake },
      signals: () => ({ cpu: 0.1, memory: 0.1, rateLimitedRecently: false, mergeQueue: 0, freeDiskGb: 100 }),
      quotaMarginMs: 0,
      checksPollMs: 1,
      agentTempDirs: [],
      update: {
        restart: () => restartedOn.push(c.head()),
        smoke: async () => ({ ok: true, output: "" }),
        install: async () => ({ ok: true, output: "" }),
        build: async () => ({ ok: true, output: "" }),
        settleEveryMs: 0,
        checkEveryMs: Number.POSITIVE_INFINITY,
      },
    });
    env.heart.sessions.detach();
    stopHeart();
    replaceHeart(again);
    again.projects.upsert({ slug: "boros", name: "boros", repos: project.repos });
    return again;
  };
  const add = () =>
    env.backend.createCard(
      project,
      Card.parse({
        ...newCard("BOR-1", { repo: "boros", writeScope: ["notes/**"] }),
        project: "boros",
        createdAt: "2026-12-08T00:00:00Z",
        status: "ready",
      }),
    );
  return { ...env, c, s, project, add, status, restart, restartedOn };
}

/** BOR-1 waits at the closed gate at `closeAt`, runs nothing meanwhile, is checkpointed by the update and resumes. */
async function waitsThenResumes(closeAt: "round" | "fix") {
  const t = reviewAtGate(closeAt);
  await t.add();
  await t.heart.command("boros", "bite", "BOR-1");
  await until(() => reviewsAtGate(t.heart.runner).has("boros/BOR-1"), WAIT);
  expect(reviewsAtGate(t.heart.runner).has("boros/BOR-1")).toBe(true);
  expect(t.status("BOR-1")).toBe("review");
  // No new review round, and no fix turn, starts while the gate is closed.
  await new Promise((r) => setTimeout(r, 200));
  expect(t.s.reviews).toBe(closeAt === "round" ? 0 : 1);
  expect(t.s.fixes).toBe(0);
  // The card is not work the restart waits for: the update applies, checkpointing it.
  expect(t.heart.inReview()).toEqual([]);
  t.c.merge("another merge");
  t.heart.updater.merged(t.project);
  await t.heart.tick();
  expect(t.restartedOn).toEqual([t.c.latest()]);
  expect(t.heart.runner.checkpoints.get("boros", "BOR-1")).not.toBeNull();

  // The next heart resumes it, and its review goes on to the merge.
  const h = t.restart();
  expect(await h.recover()).toEqual(["boros/BOR-1"]);
  await h.tick();
  await until(() => t.status("BOR-1") === "done", WAIT);
  expect(t.status("BOR-1")).toBe("done");
  expect(t.s.reviews).toBeGreaterThan(closeAt === "round" ? 0 : 1);
}

describe("a review round past the update's wait limit (FIX-256)", SLOW, () => {
  it("waits at the closed turn gate before its review round, is checkpointed by the restart and resumes after it", () =>
    waitsThenResumes("round"));

  it("waits at the closed turn gate before its fix turn, is checkpointed by the restart and resumes after it", () =>
    waitsThenResumes("fix"));
});
