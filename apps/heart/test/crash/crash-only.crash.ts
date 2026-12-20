import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CardStatus } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Db } from "../../src/db/database";
import { QuotaWakeups } from "../../src/feast/wakeups";
import { RecoveryStore } from "../../src/pipeline/recovery";
import { SettingsStore, settingsPaths } from "../../src/settings/store";
import { ANSWER, CARD, CHANGE, CHANGED_FILE, PROJECT } from "../e2e/agents";
import { git } from "../e2e/fake-github";
import { eventually, step } from "../e2e/steps";
import { createWorld, type World } from "../e2e/world";
import { type BootOptions, boot, github, onDisk, type Process } from "./driver";

/** Work a fang had done when the heart was killed. */
const PARTIAL_FILE = "src/partial.ts";
const PARTIAL = "export const half = true;";
const partial = { [PARTIAL_FILE]: `${PARTIAL}\n` };

const processes: Process[] = [];
afterEach(async () => {
  await Promise.all(processes.splice(0).map((p) => p.kill()));
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function start(world: World, options?: BootOptions): Promise<Process> {
  const process = await boot(world, options);
  processes.push(process);
  return process;
}

/** From nothing to one card of the project, through the same chats the user uses. */
async function plan(world: World, boros: Process, status: CardStatus = "ready"): Promise<void> {
  await step("create the project", async () => {
    const head = await boros.head(null);
    await boros.say(head.id, "I want a new app");
    const action = await eventually("create_project", async () => (await boros.pendingActions()).at(0));
    await boros.approveAction(action.id);
  });
  await step("create the card", async () => {
    const head = await boros.head(PROJECT);
    await boros.say(head.id, "Add a greeting");
    await eventually("the questions", async () =>
      (await boros.messages(head.id)).find((m) => m.questions !== undefined && m.questions !== null),
    );
    await boros.say(head.id, ANSWER);
    await eventually(`${CARD} to be ${status}`, async () =>
      cardStatus(world) === status ? true : undefined,
    );
  });
}

/** A new world with the card planned and the project eating it. */
async function eating(
  options: BootOptions,
  world = createWorld(),
): Promise<{ world: World; boros: Process }> {
  const boros = await start(world, options);
  await plan(world, boros);
  await step("send eat", async () => {
    expect(await boros.command(PROJECT, "eat")).toContain(CARD);
  });
  return { world, boros };
}

function cardStatus(world: World): CardStatus | undefined {
  return new Map(github(world).cards).get(`${PROJECT}/${CARD}`)?.status;
}

function reaches(world: World, status: CardStatus): Promise<true> {
  return eventually(`${CARD} to be ${status} (it is ${cardStatus(world)})`, async () =>
    cardStatus(world) === status ? true : undefined,
  );
}

const heldTurns = (boros: Process) =>
  eventually("an agent to hang", async () => ((await boros.agents()).held > 0 ? true : undefined));

function inDb<T>(world: World, read: (db: Db) => T): T {
  const db = new Db(world.paths.db);
  try {
    return read(db);
  } finally {
    db.close();
  }
}

const recovery = (world: World) => inDb(world, (db) => new RecoveryStore(db).get(PROJECT, CARD));

/** The bare repository GitHub keeps for the project. */
const bare = (world: World) => `${onDisk(world).repos}/e2e/${PROJECT}.git`;

/** The card's branch on GitHub and the commit it is at; undefined while none was pushed. */
function pushed(world: World): { branch: string; head: string } | undefined {
  const line = git(
    bare(world),
    "for-each-ref",
    "--format=%(refname:short) %(objectname)",
    `refs/heads/feat/${CARD}-*`,
  );
  const [branch, head] = line.split(" ");
  return branch && head ? { branch, head } : undefined;
}

/** The card's branch and its one open pull request: what a card with pushed work must keep. */
function published(world: World): { branch: string; head: string; pr: number } {
  const branch = pushed(world);
  const [pr, ...others] = github(world).prs;
  if (!branch || !pr || others.length > 0)
    throw new Error("expected one pushed branch with one pull request");
  expect(pr).toMatchObject({ branch: branch.branch, merged: false });
  return { ...branch, pr: pr.number };
}

/**
 * Hangs every checkout made in the card's worktree: the next run's first ones take over the worktree the killed run
 * left, so the heart is held in the middle of reopening it.
 */
function holdCheckoutOfWorktree(world: World): { held: () => boolean; release: () => void } {
  const root = join(world.paths.home, "..");
  const [hold, held] = ["hold", "held"].map((n) => join(root, n)) as [string, string];
  const worktree = join(world.paths.worktrees, PROJECT, CARD);
  writeFileSync(hold, "");
  writeFileSync(
    join(root, "Dev", PROJECT, ".git", "hooks", "post-checkout"),
    `#!/bin/sh
if [ "$(pwd -P)" = "$(cd '${worktree}' && pwd -P)" ] && [ -e '${hold}' ]; then
  : > '${held}'
  while [ -e '${hold}' ]; do sleep 0.1; done
fi
`,
    { mode: 0o755 },
  );
  return { held: () => existsSync(held), release: () => rmSync(hold) };
}

function fileOnMain(world: World, file: string): string | undefined {
  const there = git(bare(world), "ls-tree", "--name-only", "main", "--", file);
  return there ? git(bare(world), "show", `main:${file}`) : undefined;
}

/** Merged through the pull request it already had, on top of the commits its branch already had. */
async function finishesOnItsBranch(
  world: World,
  before: { branch: string; head: string; pr: number },
): Promise<void> {
  await step("finish the card on the branch and pull request it had", async () => {
    await reaches(world, "done");
    expect(github(world).prs).toEqual([
      expect.objectContaining({ number: before.pr, branch: before.branch, merged: true }),
    ]);
    // Throws when the branch was started over: the commit it had is then no ancestor of its head.
    git(bare(world), "merge-base", "--is-ancestor", before.head, `refs/heads/${before.branch}`);
    expect(fileOnMain(world, CHANGED_FILE)).toBe(CHANGE);
  });
}

/**
 * A restarted heart leaves the blocked card alone until its stored retry is due, then retries it on its branch: the
 * work it had is merged with the rest.
 */
async function retriesWhenDue(world: World): Promise<void> {
  const pending = recovery(world);
  expect(pending).toMatchObject({ cause: "fang_blocked", attempts: { fang_blocked: 1 } });
  const dueAt = Date.parse(pending?.dueAt ?? "");
  const statuses = github(world).history.length;

  const after = await start(world);
  const next = await step("move the blocked card", () =>
    eventually("a new status", async () => github(world).history.at(statuses)),
  );
  expect(next.status).toBe("ready");
  expect(Date.now()).toBeGreaterThanOrEqual(dueAt);
  // The eat ended when its only card blocked, restart or not.
  await after.command(PROJECT, "eat");
  await step("finish the retried card", () => reaches(world, "done"));
  expect(fileOnMain(world, PARTIAL_FILE)).toBe(PARTIAL);
  expect(fileOnMain(world, CHANGED_FILE)).toBe(CHANGE);
}

describe("kill -9 of the heart, in every card state", () => {
  it("in_progress mid-session, nothing pushed yet: continues with its work", async () => {
    const { world, boros } = await eating({ agents: { holdFang: true, writes: partial } });
    await step("have a fang working", async () => {
      await reaches(world, "in_progress");
      await heldTurns(boros);
    });
    await boros.kill();
    expect(cardStatus(world)).toBe("in_progress");

    await start(world);
    await step("run the card again by itself", () => reaches(world, "done"));
    expect(fileOnMain(world, CHANGED_FILE)).toBe(CHANGE);
    expect(fileOnMain(world, PARTIAL_FILE)).toBe(PARTIAL);
  });

  it("killed again while the next run reopens the worktree: continues with its work", async () => {
    const { world, boros } = await eating({ agents: { holdFang: true, writes: partial } });
    await step("have a fang working", async () => {
      await reaches(world, "in_progress");
      await heldTurns(boros);
    });
    await boros.kill();

    const checkout = holdCheckoutOfWorktree(world);
    const second = await start(world);
    await step("hang the checkout that reopens the worktree", () =>
      eventually("a held checkout", async () => (checkout.held() ? true : undefined)),
    );
    await second.kill();
    checkout.release();

    await start(world);
    await step("run the card again by itself", () => reaches(world, "done"));
    expect(fileOnMain(world, PARTIAL_FILE)).toBe(PARTIAL);
  });

  it("in_progress mid-session on a pushed branch: continues on its branch and pull request", async () => {
    const { world, boros } = await eating({ agents: { holdReview: true, writes: partial } });
    await step("push the branch and open the pull request", () => heldTurns(boros));
    const before = published(world);
    await boros.kill();
    const second = await start(world, { agents: { holdFang: true } });
    await step("have a fang working on the pushed branch", async () => {
      await reaches(world, "in_progress");
      await heldTurns(second);
    });
    await second.kill();
    expect(published(world)).toEqual(before);

    await start(world);
    await finishesOnItsBranch(world, before);
    expect(fileOnMain(world, PARTIAL_FILE)).toBe(PARTIAL);
  });

  it("review: keeps the branch and pull request and is reviewed again", async () => {
    const { world, boros } = await eating({ agents: { holdReview: true, writes: partial } });
    await step("hang the reviewer", async () => {
      await reaches(world, "review");
      await heldTurns(boros);
    });
    const before = published(world);
    await boros.kill();
    expect(cardStatus(world)).toBe("review");

    await start(world);
    await finishesOnItsBranch(world, before);
    expect(fileOnMain(world, PARTIAL_FILE)).toBe(PARTIAL);
  });

  it("awaiting_approval: still waits, runs no agent, and merges once approved", async () => {
    const { world, boros } = await eating({ agents: { irreversible: true } });
    await step("wait for approval", () => reaches(world, "awaiting_approval"));
    const before = published(world);
    const statuses = github(world).history.length;
    await boros.kill();

    const after = await start(world);
    await step("approve the card after the restart", () =>
      eventually("the card to take the approval", async () =>
        (await after.approveCard(PROJECT, CARD)) ? true : undefined,
      ),
    );
    await finishesOnItsBranch(world, before);
    expect((await after.agents()).fangs).toBe(0);
    // Approved: merging at once, then merged.
    expect(
      github(world)
        .history.slice(statuses)
        .map((h) => h.status),
    ).toEqual(["merging", "done"]);
  });

  it("approved and merging: merges without asking again", async () => {
    const { world, boros } = await eating({ agents: { irreversible: true }, hold: { checks: true } });
    await step("approve the card", async () => {
      await reaches(world, "awaiting_approval");
      await eventually("the card to take the approval", async () =>
        (await boros.approveCard(PROJECT, CARD)) ? true : undefined,
      );
    });
    await step("hold the merge on its checks", () =>
      eventually("a check", async () => (github(world).checked > 0 ? true : undefined)),
    );
    const before = published(world);
    const statuses = github(world).history.length;
    await boros.kill();

    const after = await start(world);
    await finishesOnItsBranch(world, before);
    expect((await after.agents()).fangs).toBe(0);
    expect(
      github(world)
        .history.slice(statuses)
        .map((h) => h.status),
    ).toEqual(["done"]);
  });

  it("blocked with an automatic retry pending: retries when due, on its branch", async () => {
    const { world, boros } = await eating({ agents: { fangBlocks: true, writes: partial } });
    await step("block the card and let go of it", async () => {
      await reaches(world, "blocked");
      await eventually("the card's lease to be released", async () =>
        inDb(world, (db) => db.all("SELECT 1 FROM leases")).length === 0 ? true : undefined,
      );
    });
    await boros.kill();

    await retriesWhenDue(world);
  });

  // The card is blocked before its lease is released, with a call to GitHub in between (FIX-74).
  it("blocked, killed while posting why: retries when due, on its branch", async () => {
    const { world, boros } = await eating({
      agents: { fangBlocks: true, writes: partial },
      hold: { comments: true },
    });
    await step("block the card and hang its stop comment", () =>
      eventually("the stop comment", async () => (github(world).comments.length > 0 ? true : undefined)),
    );
    expect(cardStatus(world)).toBe("blocked");
    await boros.kill();

    await retriesWhenDue(world);
  });

  it("quota-paused: continues on its branch and pull request", async () => {
    const world = createWorld();
    // The first heart must not try again before it is killed: a try refused at once backs off for minutes, longer
    // than any step here waits, and on a loaded machine the kill can be that late.
    new SettingsStore(settingsPaths(world.paths.settingsRepo, world.paths.brain)).update({
      feast: { quotaRetryMinutes: 30 },
    });
    const { boros } = await eating(
      { agents: { writes: partial, rejections: 1, refusals: Number.MAX_SAFE_INTEGER, refuseFromTurn: 1 } },
      world,
    );
    await step("pause the review fix for quota", () =>
      eventually(
        "a stored wake-up",
        async () => inDb(world, (db) => new QuotaWakeups(db).get(PROJECT, CARD)) ?? undefined,
      ),
    );
    const before = published(world);
    expect(cardStatus(world)).toBe("review");
    await boros.kill();
    // The wait is over by the time the heart is back.
    expect(inDb(world, (db) => new QuotaWakeups(db).makeDue({ project: PROJECT }))).toHaveLength(1);

    await start(world);
    await finishesOnItsBranch(world, before);
    expect(fileOnMain(world, PARTIAL_FILE)).toBe(PARTIAL);
    expect(github(world).history.map((h) => h.status)).not.toContain("blocked");
  });

  it("interview running: keeps its chat and queue and is told to continue", async () => {
    const world = createWorld();
    const boros = await start(world, { agents: { backlog: true, holdInterview: true } });
    await plan(world, boros, "backlog");
    await step("have an interview running", async () => {
      await boros.lickAll(PROJECT);
      await heldTurns(boros);
    });
    const before = await boros.interviews(PROJECT);
    expect(before?.entries).toEqual([expect.objectContaining({ card: CARD, state: "open" })]);
    const chat = before?.entries[0]?.sessionId ?? "";
    const said = await boros.messages(chat);
    await boros.kill();

    const after = await start(world);
    await step("tell the interview to continue", () =>
      eventually("the head to be told", async () =>
        (await after.agents()).headInputs.find((i) => i.includes("boros restarted during this interview")),
      ),
    );
    const resumed = await after.interviews(PROJECT);
    expect(resumed?.startedAt).toBe(before?.startedAt);
    expect(resumed?.entries.map((e) => [e.card, e.sessionId])).toEqual([[CARD, chat]]);
    expect((await after.messages(chat)).slice(0, said.length)).toEqual(said);
    expect(cardStatus(world)).toBe("backlog");
  });
});
