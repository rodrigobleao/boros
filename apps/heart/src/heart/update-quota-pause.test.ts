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
import type { FakeScript } from "../runtimes/fake";
import type { StartOptions } from "../runtimes/types";

afterEach(stopHeart);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Real git behind each heart: room for a loaded runner (FIX-127). */
const WAIT = 120_000;
const SLOW = { timeout: 240_000 };
const RESCUE = /^### Review round \d+ \(rescue\)$/m;
const isRescue = (o: StartOptions) => RESCUE.test(o.instructions);

/** A reviewer's verdict asking for one change with evidence (ADR 0048). */
const changes = (summary: string) =>
  `\`\`\`boros-verdict\n${JSON.stringify({
    verdict: "changes",
    findings: [
      { severity: "blocking", file: "notes/a.md", summary, evidence: `notes/a.md:1 shows ${summary}` },
    ],
  })}\n\`\`\``;

/**
 * A heart whose own project is `boros` (its checkout cloned from a bare origin), on a clock the test moves. BOR-1's
 * reviews ask for changes until its rescue round has answered; the rescue round's first turn is refused for the
 * session quota, which resets two hours later. The heart that boots after a restart has a clock of its own, so the
 * process that restarted (a fake restart leaves it alive) never takes the card's wake-up.
 */
function quotaPausedRescue() {
  let clock = new Date();
  let old: Date | null = null;
  let rescued = false;
  let refused = 0;
  const reset = () => new Date(clock.getTime() + 2 * HOUR).toISOString();
  const script: FakeScript = {
    respond: (opts, text) => {
      if (opts.level === "investigator") {
        if (text.startsWith("Verify the findings")) return "ok";
        return rescued ? approve : changes(`problem ${Math.random()}`);
      }
      if (isRescue(opts)) rescued = true;
      return report("done", { lessons: [] });
    },
    quota: (opts) => (isRescue(opts) && refused++ === 0 ? { resetsAt: reset() } : undefined),
    writes: (opts): Record<string, string> =>
      opts.cwd.endsWith("BOR-2")
        ? { "docs/b.md": "b\n" }
        : { "notes/a.md": `${isRescue(opts) ? "rescued" : "a"}\n` },
  };

  const root = tempDir("update-quota");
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
  const mergeOnMain = (title: string) => {
    writeFileSync(join(seed, "merged.txt"), `${title}\n`);
    git(seed, "add", "-A");
    git(seed, "commit", "-qm", title);
    git(seed, "push", "-q", "origin", "main");
  };
  const latest = () => git(seed, "rev-parse", "HEAD").trim();

  const restartedOn: string[] = [];
  const update: HeartUpdate = {
    restart: () => restartedOn.push(git(repo, "rev-parse", "HEAD").trim()),
    smoke: async () => ({ ok: true, output: "" }),
    install: async () => ({ ok: true, output: "" }),
    build: async () => ({ ok: true, output: "" }),
    settleEveryMs: 0,
  };
  const env = setup(script, undefined, { repoDir: repo, update, now: () => old ?? clock });
  env.settings.update({
    scheduler: { updateBatchMinutes: 0, updateDrainMinutes: 30, updateMaxWaitMinutes: 60 },
    // A long retry interval: the refused rescue round waits for its window's reset.
    feast: { quotaRetryMinutes: 600 },
    roles: { rescue: [{ runtime: "fake", tier: "reasoning", model: "rescue-a" }] },
  });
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
      mergeOnMain(title);
    },
  });
  const add = (id: string, extra: Partial<Card> = {}) =>
    env.backend.createCard(
      project,
      Card.parse({
        ...newCard(id, { repo: "boros", writeScope: ["notes/**"], ...extra }),
        project: "boros",
        createdAt: "2026-12-08T00:00:00Z",
        status: "ready",
      }),
    );
  const status = (id: string) => env.backend.cards.get(`boros/${id}`)?.status;
  const paused = () => env.heart.wakeups.get("boros", "BOR-1")?.consumedAt === null;
  /** The heart that boots after the restart: same state and checkout, the test's clock. */
  const restart = () => {
    old = clock;
    const again = new Heart({ ...env.heart.d, now: () => clock, update: { ...update } });
    stopHeart();
    replaceHeart(again);
    again.projects.upsert({ slug: "boros", name: "boros", repos: project.repos });
    return again;
  };
  const later = (ms: number) => {
    clock = new Date(clock.getTime() + ms);
  };
  return {
    ...env,
    project,
    add,
    status,
    paused,
    restart,
    later,
    restartedOn,
    latest,
    mergeOnMain,
    refused: () => refused,
  };
}

/** Until BOR-1's rescue round has been refused for quota and waits for its window's reset. */
async function untilRescuePaused(t: ReturnType<typeof quotaPausedRescue>) {
  await until(() => t.paused() && t.heart.runner.pauses.has("boros/BOR-1"), WAIT);
  expect(t.refused()).toBe(1);
  expect(t.status("BOR-1")).toBe("review");
}

describe("a card paused for quota and the self-update (boros#1704)", SLOW, () => {
  it("checkpoints a rescue round paused for quota instead of waiting for it, and applies the update during the pause", async () => {
    const t = quotaPausedRescue();
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    // The update is due while BOR-1 is in review, before its rescue round starts.
    await until(() => t.status("BOR-1") === "review", WAIT);
    t.mergeOnMain("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    expect(t.heart.updater.isPending()).toBe(true);
    await untilRescuePaused(t);

    // The paused card runs nothing: it is no restart blocker.
    expect(t.heart.restartBlockers()).toEqual([]);
    // The wait limit passes while the quota pause lasts.
    t.later(61 * MINUTE);
    await t.heart.tick();
    await until(() => t.restartedOn.length > 0, WAIT);
    expect(t.restartedOn).toEqual([t.latest()]);
    expect(t.heart.runner.checkpoints.get("boros", "BOR-1")).not.toBeNull();
    expect(t.heart.wakeups.get("boros", "BOR-1")?.consumedAt).toBeNull();
  });

  it("starts Ready cards at once when the window resets after the update applied, and resumes the paused card from its checkpoint", async () => {
    const t = quotaPausedRescue();
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.status("BOR-1") === "review", WAIT);
    t.mergeOnMain("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    await untilRescuePaused(t);
    t.later(61 * MINUTE);
    await t.heart.tick();
    await until(() => t.restartedOn.length > 0, WAIT);
    const wakeAt = t.heart.wakeups.get("boros", "BOR-1")?.wakeAt ?? "";

    const h = t.restart();
    expect(await h.recover()).toEqual(["boros/BOR-1"]);
    await t.add("BOR-2", { writeScope: ["docs/**"] });
    await h.command("boros", "eat");
    await h.tick();
    // Before the reset the card stays checkpointed, held by its stored wake-up.
    expect(h.runningCards()).not.toContain("boros/BOR-1");

    t.later(Date.parse(wakeAt) - h.now().getTime() + 1_000);
    await h.tick();
    await until(() => t.status("BOR-2") !== "ready", WAIT);
    await until(() => t.status("BOR-1") === "done" && t.status("BOR-2") === "done", WAIT);
  });

  it("starts Ready cards at once when the window resets with no update pending, and resumes the paused rescue round", async () => {
    const t = quotaPausedRescue();
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await untilRescuePaused(t);
    expect(t.heart.updater.isPending()).toBe(false);
    const wakeAt = t.heart.wakeups.get("boros", "BOR-1")?.wakeAt ?? "";
    await t.add("BOR-2", { writeScope: ["docs/**"] });
    await t.heart.command("boros", "eat");

    t.later(Date.parse(wakeAt) - t.heart.now().getTime() + 1_000);
    await t.heart.tick();
    await until(() => t.status("BOR-2") !== "ready", WAIT);
    await until(() => t.status("BOR-1") === "done" && t.status("BOR-2") === "done", WAIT);
    expect(t.restartedOn).toEqual([]);
  });
});
