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
import { clock as hhmm } from "../connectivity/connectivity";
import type { CardsBackend } from "../core/backend";
import { Heart } from "../heart";
import { quotaPausedCards } from "../pipeline/runner/parking";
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

/** Which turn of BOR-1 the runtime refuses for quota, once: its rescue round's, its first review's, or its first fix's. */
type Refused = "rescue" | "review" | "fix";

const isReview = (o: StartOptions, text: string) =>
  o.level === "investigator" &&
  !o.instructions.includes("You are the boros review verifier") &&
  !text.startsWith("Verify the findings");
const isFix = (o: StartOptions, text: string) =>
  o.level === "executor" && !isRescue(o) && !text.startsWith("Implement this card now");

/**
 * A heart whose own project is `boros` (its checkout cloned from a bare origin), on a clock the test moves. BOR-1's
 * reviews ask for changes until its rescue round has answered; one of its turns (`refuse`) is refused for the session
 * quota, which resets two hours later. With `hangReview`, its first review hangs instead of answering. The heart that
 * boots after a restart has a clock of its own, so the process that restarted (a fake restart leaves it alive) never
 * takes the card's wake-up.
 */
function quotaPausedCard(opts: { refuse?: Refused; hangReview?: boolean } = {}) {
  const refuse = opts.refuse ?? "rescue";
  let clock = new Date();
  let old: Date | null = null;
  let rescued = false;
  let refused = 0;
  let reviews = 0;
  const reset = () => new Date(clock.getTime() + 2 * HOUR).toISOString();
  const refusable = (o: StartOptions, text: string) =>
    refuse === "rescue" ? isRescue(o) : refuse === "review" ? isReview(o, text) : isFix(o, text);
  const script: FakeScript = {
    respond: (o, text) => {
      if (o.level === "investigator") {
        if (text.startsWith("Verify the findings")) return "ok";
        return rescued ? approve : changes(`problem ${Math.random()}`);
      }
      if (isRescue(o)) rescued = true;
      return report("done", { lessons: [] });
    },
    quota: (o, text) => (refusable(o, text) && refused++ === 0 ? { resetsAt: reset() } : undefined),
    hang: (o, text) => opts.hangReview === true && isReview(o, text) && reviews++ === 0,
    writes: (o): Record<string, string> =>
      o.cwd.endsWith("BOR-2")
        ? { "docs/b.md": "b\n" }
        : { "notes/a.md": `${isRescue(o) ? "rescued" : "a"}\n` },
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
    now: () => clock,
  };
}

const KEY = "boros/BOR-1";

/** Until BOR-1's refused turn waits in this process for its window's reset. */
async function untilPaused(t: ReturnType<typeof quotaPausedCard>) {
  await until(() => t.paused() && t.heart.runner.pauses.has(KEY), WAIT);
  expect(t.refused()).toBe(1);
  expect(t.status("BOR-1")).toBe("review");
}

/** The update becomes due while BOR-1 is in review, before its rescue round starts; then the rescue round pauses. */
async function updateThenRescuePause(t: ReturnType<typeof quotaPausedCard>) {
  await t.add("BOR-1");
  await t.heart.command("boros", "bite", "BOR-1");
  await until(() => t.status("BOR-1") === "review", WAIT);
  t.mergeOnMain("another merge");
  t.heart.updater.merged(t.project);
  await t.heart.tick();
  expect(t.heart.updater.isPending()).toBe(true);
  await untilPaused(t);
  // The paused card runs nothing: it is no restart blocker.
  expect(t.heart.restartBlockers()).toEqual([]);
  // The wait limit passes while the quota pause lasts: the update applies.
  t.later(61 * MINUTE);
  await t.heart.tick();
  await until(() => t.restartedOn.length > 0, WAIT);
}

/** The rescue session BOR-1 started (the one refused for quota). */
function rescueSession(t: ReturnType<typeof quotaPausedCard>): string {
  return (
    t.db.get<{ id: string }>("SELECT id FROM sessions WHERE role = 'rescue' ORDER BY started_at")?.id ?? ""
  );
}

describe("a card paused for quota and the self-update (boros#1704)", SLOW, () => {
  it("checkpoints a rescue round paused for quota instead of waiting for it, and applies the update during the pause", async () => {
    const t = quotaPausedCard();
    await updateThenRescuePause(t);
    expect(t.restartedOn).toEqual([t.latest()]);
    // The checkpoint holds the paused rescue session, not the fang it replaced (ADR 0071, ADR 0107).
    const checkpoint = t.heart.runner.checkpoints.get("boros", "BOR-1");
    expect(checkpoint?.session).toBe(rescueSession(t));
    expect(checkpoint?.runtimeSessionId).toBeTruthy();
    expect(t.heart.wakeups.get("boros", "BOR-1")?.consumedAt).toBeNull();
    expect(t.heart.recovery.rescueUsed("boros", "BOR-1")).toBe(true);
  });

  it("starts Ready cards at once when the window resets after the update applied, and resumes the paused card from its checkpoint", async () => {
    const t = quotaPausedCard();
    await updateThenRescuePause(t);
    const checkpoint = t.heart.runner.checkpoints.get("boros", "BOR-1");
    expect(checkpoint?.session).toBe(rescueSession(t));
    const wakeAt = t.heart.wakeups.get("boros", "BOR-1")?.wakeAt ?? "";

    const h = t.restart();
    expect(await h.recover()).toEqual([KEY]);
    await t.add("BOR-2", { writeScope: ["docs/**"] });
    await h.command("boros", "eat");
    await h.tick();
    // Before the reset nothing of the refused runtime starts: the card stays checkpointed, held by its wake-up.
    expect(h.runningCards()).not.toContain(KEY);
    expect(h.runningCards()).not.toContain("boros/BOR-2");
    expect(t.status("BOR-2")).toBe("ready");

    t.later(Date.parse(wakeAt) - h.now().getTime() + 1_000);
    await h.tick();
    // The reset tick itself starts the Ready card and resumes the paused one.
    expect(h.runningCards()).toEqual(expect.arrayContaining([KEY, "boros/BOR-2"]));
    // It resumes the rescue session it was checkpointed in, with its runtime session.
    await until(() => t.fake.sessions.some((s) => s.resume === checkpoint?.runtimeSessionId), WAIT);
    expect(h.runner.fangOf("boros", "BOR-1")).toBe(checkpoint?.session);
    await until(() => t.status("BOR-1") === "done" && t.status("BOR-2") === "done", WAIT);
  });

  it("starts Ready cards at once when the window resets with no update pending, and resumes the paused rescue round", async () => {
    const t = quotaPausedCard();
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await untilPaused(t);
    expect(t.heart.updater.isPending()).toBe(false);
    const wakeAt = t.heart.wakeups.get("boros", "BOR-1")?.wakeAt ?? "";
    await t.add("BOR-2", { writeScope: ["docs/**"] });
    await t.heart.command("boros", "eat");
    await t.heart.tick();
    expect(t.heart.runningCards()).not.toContain("boros/BOR-2");
    expect(t.status("BOR-2")).toBe("ready");

    t.later(Date.parse(wakeAt) - t.heart.now().getTime() + 1_000);
    await t.heart.tick();
    // The reset tick itself takes the wake-up, wakes the paused round and starts the Ready card.
    expect(t.heart.wakeups.get("boros", "BOR-1")?.consumedAt).not.toBeNull();
    expect(t.heart.runningCards()).toContain("boros/BOR-2");
    await until(() => !t.heart.runner.pauses.has(KEY), WAIT);
    await until(() => t.status("BOR-1") === "done" && t.status("BOR-2") === "done", WAIT);
    expect(t.restartedOn).toEqual([]);
  });

  it("names what an overdue update waits for and since when, while it gives way and once it holds new cards", async () => {
    const t = quotaPausedCard({ hangReview: true });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.status("BOR-1") === "review" && t.heart.inReview().includes(KEY), WAIT);
    const due = t.now();
    t.mergeOnMain("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    const since = due.toISOString();

    // Past the 30-minute deadline the update gives way to the review: new cards start, and the board says so.
    t.later(31 * MINUTE);
    await t.heart.tick();
    expect(t.heart.updater.drain()).toBeNull();
    const giving = t.heart.feastUpdate();
    expect(giving?.state).toBe("draining");
    expect(giving?.waitsFor?.work).toEqual([KEY]);
    expect(Date.parse(giving?.waitsFor?.since ?? "")).toBeLessThanOrEqual(Date.parse(since) + 1_000);
    expect(giving?.waitsFor?.cardsStart).toBe(true);
    expect(await t.heart.command("boros", "rattle")).toContain(
      `since ${hhmm(new Date(giving?.waitsFor?.since ?? ""))} it waits for ${KEY}, past the drain deadline; new cards and interviews start meanwhile`,
    );

    // Past the 60-minute wait limit it holds new cards until it applies, still naming the review and since when.
    t.later(30 * MINUTE);
    await t.heart.tick();
    const holding = t.heart.feastUpdate();
    expect(holding?.waitsFor).toEqual({ work: [KEY], since: giving?.waitsFor?.since, cardsStart: false });
    expect(await t.heart.command("boros", "rattle")).toContain(
      `no new card or interview starts; since ${hhmm(new Date(giving?.waitsFor?.since ?? ""))} it waits for ${KEY}`,
    );
  });

  for (const refuse of ["review", "fix"] as const) {
    it(`keeps a ${refuse} turn woken from its quota pause while the update's turn gate is closed: the restart still checkpoints it`, async () => {
      const t = quotaPausedCard({ refuse });
      await t.add("BOR-1");
      await t.heart.command("boros", "bite", "BOR-1");
      await untilPaused(t);
      expect(t.heart.restartBlockers()).toEqual([]);
      // The update closes the turn gate (it is about to build and restart), then the window resets.
      t.heart.parkTurnsForUpdate(10 * MINUTE);
      const sent = t.fake.messages.length;
      t.later(2 * HOUR + MINUTE);
      await until(() => !t.heart.runner.pauses.has(KEY), WAIT);
      // Woken, it sends nothing while the gate is closed, and the restart still checkpoints it.
      await new Promise((r) => setTimeout(r, 500));
      expect(t.fake.messages.length).toBe(sent);
      expect(quotaPausedCards(t.heart.runner).has(KEY)).toBe(true);
      expect(t.heart.restartBlockers()).toEqual([]);
      // The gate opens (the update did not restart after all): the turn goes on.
      t.heart.parkTurnsForUpdate(null);
      await until(() => t.fake.messages.length > sent, WAIT);
      expect(quotaPausedCards(t.heart.runner).has(KEY)).toBe(false);
    });
  }
});
