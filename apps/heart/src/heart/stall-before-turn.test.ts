import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { branchName, Card } from "@boros/shared";
import { afterEach, expect, it, vi } from "vitest";
import { approve, chatSays, git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { Git } from "../git";
import * as recovery from "../pipeline/recovery";
import { PreTurnStall, preparingRuns } from "../pipeline/runner/turns";

afterEach(() => {
  vi.restoreAllMocks();
  stopHeart();
});

async function ready({
  lockfileExec,
  writeScope,
}: {
  lockfileExec?: recovery.LockfileExec;
  writeScope?: string[];
} = {}) {
  let clock = new Date("2026-12-08T10:00:00Z");
  const t = setup(
    {
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/a.ts": "a\n" },
    },
    undefined,
    { now: () => clock, ...(lockfileExec ? { lockfileExec } : {}) },
  );
  // Let real Git reach the hung step, then fire its three-minute deadline without speeding up any other command.
  const timers = vi.spyOn(globalThis, "setTimeout");
  const repeat = globalThis.setInterval;
  vi.spyOn(globalThis, "setInterval").mockImplementation((callback, ms, ...args) =>
    repeat(callback, ms === 3 * 60_000 ? 1_500 : ms, ...args),
  );
  const project = t.heart.projects.get("app");
  const card = Card.parse({
    ...newCard("APP-1", writeScope ? { writeScope } : {}),
    project: "app",
    createdAt: clock.toISOString(),
    status: "ready",
  });
  await t.backend.createCard(project, card);
  return {
    ...t,
    card,
    project,
    status: () => t.backend.cards.get("app/APP-1")?.status,
    start: () => t.heart.command("app", "bite", card.id),
    expireStep: () => {
      const deadline = timers.mock.calls.findLast(([, ms]) => ms === 3 * 60_000);
      deadline?.[0]();
    },
    advance: async () => {
      clock = new Date(clock.getTime() + 10_000);
      await t.heart.tick();
    },
  };
}

it("hands supervision to the first turn even when the same steps run again before review", async () => {
  const t = await ready();
  await t.start();
  await t.heart.idle();
  expect(t.status()).toBe("done");
  const fang = t.heart.runner.lastFangSession("app", t.card.id);
  expect(fang).toBeTruthy();
  expect(chatSays(t.heart, fang ?? "", "bringing in awaited dependencies")).toBe(true);
  expect(chatSays(t.heart, fang ?? "", "rebasing the retry branch")).toBe(false);
  expect(chatSays(t.heart, fang ?? "", "opening the retry pull request")).toBe(false);
});

it("stops and automatically retries a conflict retry hung before its first fang turn", async () => {
  const t = await ready();
  const branch = branchName(t.card);
  git(t.code, "checkout", "-b", branch);
  mkdirSync(join(t.code, "src"), { recursive: true });
  writeFileSync(join(t.code, "src/a.ts"), "card work\n");
  git(t.code, "add", "src/a.ts");
  git(t.code, "commit", "-m", "Add card work");
  git(t.code, "checkout", "main");
  git(t.code, "commit", "--allow-empty", "-m", "Advance the default branch");
  const main = git(t.code, "rev-parse", "main").trim();
  t.heart.runner.saveRetry("app", t.card.id, {
    reason: "retry the conflict",
    blocked: "conflict",
    found: true,
    branch,
    cause: "conflict",
  });
  const integrate = vi.spyOn(recovery, "integrateOnto").mockImplementationOnce(() => new Promise(() => {}));
  const keep = vi.spyOn(t.heart.runner, "keepStopped").mockImplementationOnce(() => new Promise(() => {}));
  const rest = vi.spyOn(t.heart.runner, "restWorktree").mockImplementationOnce(() => new Promise(() => {}));
  await t.start();
  await until(() => integrate.mock.calls.length > 0, 5_000);
  expect(t.status()).toBe("in_progress");
  expect(t.fake.messages).toHaveLength(0);
  t.expireStep();
  await until(() => t.status() === "blocked" && t.heart.runningCards().length === 0, 3_000);

  expect(keep).not.toHaveBeenCalled();
  expect(rest).not.toHaveBeenCalled();
  keep.mockRestore();
  rest.mockRestore();
  expect(t.fake.messages).toHaveLength(0);
  expect(t.heart.recovery.get("app", t.card.id)).toMatchObject({
    cause: "stalled",
    reason: expect.stringContaining("rebasing the retry branch"),
    dueAt: expect.any(String),
  });
  await t.advance();
  expect(t.status()).toBe("ready");
  await t.start();
  await t.heart.idle();
  expect(t.status()).toBe("done");
  expect(t.fake.messages.some((m) => m.text.startsWith("Implement this card now"))).toBe(false);
  expect(git(t.code, "merge-base", main, branch).trim()).toBe(main);
});

it("stops and retries a run whose in-progress status write never returns", async () => {
  const t = await ready();
  const apply = t.backend.setStatus.bind(t.backend);
  let release = () => {};
  const hung = new Promise<void>((resolve) => {
    release = resolve;
  });
  // GitHubCards serializes a card's writes: every write waits behind the hung first one, as the blocked write does.
  const write = vi.spyOn(t.backend, "setStatus").mockImplementation(async (...args) => {
    await hung;
    return apply(...args);
  });
  await t.start();
  await until(() => write.mock.calls.some((c) => c[2] === "in_progress"), 3_000);
  t.expireStep();
  await until(
    () => write.mock.calls.some((c) => c[2] === "blocked") && t.heart.runningCards().length === 0,
    10_000,
  );
  expect(t.heart.recovery.get("app", t.card.id)).toMatchObject({
    cause: "stalled",
    reason: expect.stringContaining("marking the card in progress"),
    dueAt: expect.any(String),
  });
  // The retry falls due while the card still reads as in progress, then the queue moves.
  await t.advance();
  await t.advance();
  release();
  await until(() => t.status() === "blocked" || t.status() === "ready", 3_000);
  for (let i = 0; i < 10 && t.status() !== "ready"; i++) await t.advance();
  expect(t.status()).toBe("ready");
});

it("stops a run whose review status write never returns", async () => {
  const t = await ready();
  const branch = branchName(t.card);
  git(t.code, "checkout", "-b", branch);
  mkdirSync(join(t.code, "src"), { recursive: true });
  writeFileSync(join(t.code, "src/a.ts"), "card work\n");
  git(t.code, "add", "src/a.ts");
  git(t.code, "commit", "-m", "Add card work");
  git(t.code, "checkout", "main");
  t.heart.runner.saveRetry("app", t.card.id, {
    reason: "retry the conflict",
    blocked: "conflict",
    found: true,
    branch,
    cause: "conflict",
  });
  const apply = t.backend.setStatus.bind(t.backend);
  const write = vi.spyOn(t.backend, "setStatus").mockImplementation((...args) => {
    if (args[2] === "review") return new Promise(() => {});
    return apply(...args);
  });
  await t.start();
  await until(() => write.mock.calls.some((c) => c[2] === "review"), 10_000);
  t.expireStep();
  await until(() => t.status() === "blocked" && t.heart.runningCards().length === 0, 10_000);
  expect(t.heart.recovery.get("app", t.card.id)).toMatchObject({
    cause: "stalled",
    reason: expect.stringContaining("moving the card to review"),
    dueAt: expect.any(String),
  });
});

it("names the blocked-status write in the chat when an ordinary stop before the first turn waits on it", async () => {
  const t = await ready();
  const apply = t.backend.setStatus.bind(t.backend);
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(t.backend, "setStatus").mockImplementation(async (...args) => {
    if (args[2] === "blocked") await pending;
    return apply(...args);
  });
  const rebase = vi
    .spyOn(recovery, "integrateOnto")
    .mockImplementationOnce(() => Promise.reject(new Error("rebase failed")));
  const branch = branchName(t.card);
  git(t.code, "checkout", "-b", branch);
  git(t.code, "commit", "--allow-empty", "-m", "Card work");
  git(t.code, "checkout", "main");
  t.heart.runner.saveRetry("app", t.card.id, {
    reason: "retry the conflict",
    blocked: "conflict",
    found: true,
    branch,
    cause: "conflict",
  });
  await t.start();
  try {
    await until(() => rebase.mock.calls.length > 0, 5_000);
    await until(() => t.heart.runningCards().length === 0, 15_000);
    const fang = t.heart.runner.lastFangSession("app", t.card.id) ?? "";
    expect(chatSays(t.heart, fang, "marking the card blocked")).toBe(true);
  } finally {
    release();
    await t.heart.idle();
  }
});

it("releases a stalled run while its issue comment is still pending", async () => {
  const t = await ready();
  const checkout = vi
    .spyOn(t.heart.runner, "openWorktree")
    .mockImplementationOnce(() => new Promise(() => {}));
  await t.start();
  await until(() => checkout.mock.calls.length === 1);
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const comment = vi.spyOn(t.backend, "comment").mockReturnValueOnce(pending);
  try {
    t.expireStep();
    await until(() => comment.mock.calls.length === 1, 3_000);
    expect(comment.mock.calls[0]?.[2]).toContain("opening the worktree");
    await until(() => t.heart.runningCards().length === 0, 3_000);
    await t.advance();
    expect(t.status()).toBe("ready");
  } finally {
    release();
    await t.heart.idle();
  }
});

it("releases a stalled run while its blocked-status write waits behind a hung GitHub request", async () => {
  const t = await ready();
  const checkout = vi
    .spyOn(t.heart.runner, "openWorktree")
    .mockImplementationOnce(() => new Promise(() => {}));
  await t.start();
  await until(() => checkout.mock.calls.length === 1);
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const apply = t.backend.setStatus.bind(t.backend);
  // The write queues behind the hung request and lands once it moves.
  const write = vi.spyOn(t.backend, "setStatus").mockImplementationOnce(async (...args) => {
    await pending;
    return apply(...args);
  });
  try {
    t.expireStep();
    await until(() => write.mock.calls.some((c) => c[2] === "blocked"), 3_000);
    await until(() => t.heart.runningCards().length === 0, 10_000);
  } finally {
    release();
    await t.heart.idle();
  }
  await t.advance();
  expect(t.status()).toBe("ready");
});

it("arms the retry again when the blocked-status write lands after the retry fell due", async () => {
  const t = await ready();
  const checkout = vi
    .spyOn(t.heart.runner, "openWorktree")
    .mockImplementationOnce(() => new Promise(() => {}));
  await t.start();
  await until(() => checkout.mock.calls.length === 1);
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const apply = t.backend.setStatus.bind(t.backend);
  vi.spyOn(t.backend, "setStatus").mockImplementationOnce(async (...args) => {
    await pending;
    return apply(...args);
  });
  t.expireStep();
  await until(() => t.heart.runningCards().length === 0, 10_000);
  // The retry falls due while the card still reads as in progress: the tick drops it.
  await t.advance();
  await t.advance();
  release();
  await until(() => t.status() !== "in_progress", 3_000);
  await t.heart.idle();
  for (let i = 0; i < 10 && t.status() !== "ready"; i++) await t.advance();
  expect(t.status()).toBe("ready");
});

it("kills a hung checkout hook and frees the slot for the automatic retry", async () => {
  const t = await ready();
  const started = join(t.root, "checkout-started");
  const late = join(t.root, "checkout-wrote-late");
  const hooks = join(t.root, "hooks");
  mkdirSync(hooks);
  writeFileSync(
    join(hooks, "post-checkout"),
    `#!/bin/sh
test -e '${started}' && exit 0
(touch '${started}'; sleep 3; touch '${late}') &
wait
`,
    { mode: 0o755 },
  );
  git(t.code, "config", "core.hooksPath", hooks);

  await t.start();
  await until(() => existsSync(started), 5_000);
  t.expireStep();
  await until(() => t.status() === "blocked" && t.heart.runningCards().length === 0, 5_000);
  expect(t.heart.recovery.get("app", t.card.id)?.reason).toContain("opening the worktree");
  await t.advance();
  expect(t.status()).toBe("ready");
  await t.start();
  await t.heart.idle();
  expect(t.status()).toBe("done");
  await delay(3_000);
  expect(existsSync(late)).toBe(false);
});

it("releases the run even when a detached hook child holds the output pipes open", async () => {
  const t = await ready();
  const hooks = join(t.root, "hooks");
  const holding = join(t.root, "holding");
  const release = join(t.root, "release");
  mkdirSync(hooks);
  // A separate group survives the checkout's SIGKILL and inherits its output.
  writeFileSync(
    join(hooks, "post-checkout"),
    `#!/usr/bin/env node
const { spawn } = require("node:child_process");
spawn(process.execPath, ["-e", \`
  const fs = require("node:fs");
  fs.writeFileSync(process.argv[1], "");
  setInterval(() => { if (fs.existsSync(process.argv[2])) process.exit(0); }, 20);
  setTimeout(() => process.exit(1), 10000);
\`, "${holding}", "${release}"], { detached: true, stdio: "inherit" });
`,
    { mode: 0o755 },
  );
  git(t.code, "config", "core.hooksPath", hooks);
  try {
    await t.start();
    await until(() => existsSync(holding), 5_000);
    t.expireStep();
    await until(() => t.status() === "blocked" && t.heart.runningCards().length === 0, 4_000);
    expect(t.heart.recovery.get("app", t.card.id)).toMatchObject({
      cause: "stalled",
      reason: expect.stringContaining("opening the worktree"),
      dueAt: expect.any(String),
    });
  } finally {
    writeFileSync(release, "");
    await t.heart.idle();
  }
});

it("kills a package manager and its children when lockfile preparation times out", async () => {
  const inputs: string[] = [];
  const t = await ready({
    writeScope: ["package-lock.json"],
    lockfileExec: async (_cmd, _args, cwd, signal) => {
      const path = join(cwd, "package-lock.json");
      inputs.push(readFileSync(path, "utf8"));
      if (inputs.length > 1) {
        writeFileSync(path, '{"main":true,"card":true}');
        return { ok: true, out: "" };
      }
      return recovery.runPackageManager(
        "/bin/sh",
        [
          "-c",
          'echo partial > package-lock.json; (touch "$1"; sleep 3; touch "$2") & wait',
          "lockfile-test",
          started,
          late,
        ],
        cwd,
        signal,
      );
    },
  });
  const branch = branchName(t.card);
  const lockfile = join(t.code, "package-lock.json");
  const started = join(t.root, "package-manager-started");
  const late = join(t.root, "package-manager-wrote-late");
  const commit = (content: string) => {
    writeFileSync(lockfile, content);
    git(t.code, "add", "package-lock.json");
    git(t.code, "commit", "-m", content);
  };
  commit("{}");
  git(t.code, "checkout", "-b", branch);
  commit('{"card":true}');
  git(t.code, "checkout", "main");
  commit('{"main":true}');
  t.heart.runner.saveRetry("app", t.card.id, {
    reason: "retry the conflict",
    blocked: "conflict",
    found: true,
    branch,
    cause: "conflict",
  });
  await t.start();
  await until(() => existsSync(started), 5_000);
  t.expireStep();
  await until(() => t.status() === "blocked" && t.heart.runningCards().length === 0, 5_000);
  expect(t.heart.recovery.get("app", t.card.id)?.reason).toContain("regenerating conflicted lockfiles");
  await t.advance();
  expect(t.status()).toBe("ready");
  await t.start();
  await t.heart.idle();
  expect(inputs).toEqual(['{"main":true}', '{"main":true}']);
  expect(git(t.code, "show", `${branch}:package-lock.json`)).toBe('{"main":true,"card":true}');
  expect(t.status()).toBe("done");
  await delay(3_000);
  expect(existsSync(late)).toBe(false);
});

it("does not merge or consume the wait record when a dependency fetch outlives preparation", async () => {
  const t = await ready();
  const key = "waited:app/APP-1";
  const waiting = JSON.stringify(["APP-2"]);
  t.db.kvSet(key, waiting);
  git(t.code, "remote", "add", "origin", t.code);
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tryRun = Git.prototype.tryRun;
  const waited = vi.spyOn(t.heart.runner, "takeWaited");
  let fetching = false;
  const commands = vi.spyOn(Git.prototype, "tryRun").mockImplementation(async function (this: Git, ...args) {
    if (args.join(" ") === "fetch origin") {
      fetching = true;
      await pending;
      return { ok: true, out: "" };
    }
    return tryRun.apply(this, args);
  });
  await t.start();
  await until(() => fetching, 5_000);
  t.expireStep();
  await until(() => t.status() === "blocked" && t.heart.runningCards().length === 0, 4_000);
  release();
  await Promise.allSettled(waited.mock.results.map((result) => result.value));
  expect(commands.mock.calls.some(([command]) => command === "merge")).toBe(false);
  expect(t.db.kvGet(key)).toBe(waiting);
  expect(t.heart.recovery.get("app", t.card.id)?.reason).toContain("bringing in awaited dependencies");
});

it("stops an initial fetch that never returns and schedules recovery", async () => {
  const t = await ready();
  git(t.code, "remote", "add", "origin", t.code);
  const tryRun = Git.prototype.tryRun;
  let fetching = false;
  vi.spyOn(Git.prototype, "tryRun").mockImplementation(function (this: Git, ...args) {
    if (args[0] === "fetch") {
      fetching = true;
      return new Promise(() => {});
    }
    return tryRun.apply(this, args);
  });
  await t.start();
  await until(() => fetching, 5_000);
  t.expireStep();
  await until(() => t.status() === "blocked" && t.heart.runningCards().length === 0, 3_000);
  expect(t.heart.recovery.get("app", t.card.id)).toMatchObject({
    cause: "stalled",
    reason: expect.stringContaining("fetching origin"),
    dueAt: expect.any(String),
  });
  await t.advance();
  expect(t.status()).toBe("ready");
});

async function cancelledCI() {
  const t = await ready();
  const branch = branchName(t.card);
  git(t.code, "checkout", "-b", branch);
  writeFileSync(join(t.code, "src/a.ts"), "card work\n");
  git(t.code, "add", "src/a.ts");
  git(t.code, "commit", "-m", "Add card work");
  git(t.code, "checkout", "main");
  t.heart.runner.saveRetry("app", t.card.id, {
    reason: "retry cancelled CI",
    blocked: "CI was cancelled",
    found: true,
    branch,
    cause: "ci_cancelled",
  });
  return t;
}

it("names a cancelled-CI retry's early integration before sending a fang turn", async () => {
  const t = await cancelledCI();
  const integrate = vi.spyOn(recovery, "integrateOnto").mockImplementationOnce(() => new Promise(() => {}));
  await t.start();
  await until(() => integrate.mock.calls.length > 0, 5_000);
  const fang = t.heart.runner.fangOf("app", t.card.id) ?? "";
  expect(chatSays(t.heart, fang, "rebasing the retry branch")).toBe(true);
  expect(t.fake.messages).toHaveLength(0);
  t.expireStep();
  await until(() => t.status() === "blocked" && t.heart.runningCards().length === 0, 3_000);
  expect(t.heart.recovery.get("app", t.card.id)?.cause).toBe("stalled");
});

it("bounds saving the branch when a retry stops before it sends a turn", async () => {
  const t = await cancelledCI();
  vi.spyOn(recovery, "integrateOnto").mockRejectedValueOnce(new Error("cannot rebase"));
  const keep = vi.spyOn(t.heart.runner, "keepStopped").mockImplementationOnce(() => new Promise(() => {}));
  await t.start();
  await until(() => keep.mock.calls.length === 1);
  const fang = t.heart.runner.fangOf("app", t.card.id) ?? "";
  const step = "keeping the work before stopping";
  expect(chatSays(t.heart, fang, step)).toBe(true);
  expect(t.fake.messages).toHaveLength(0);
  t.expireStep();
  await until(() => t.status() === "blocked" && t.heart.runningCards().length === 0, 4_000);
  expect(keep).toHaveBeenCalledTimes(1);
  expect(t.heart.recovery.get("app", t.card.id)).toMatchObject({
    cause: "stalled",
    reason: expect.stringContaining(step),
    dueAt: expect.any(String),
  });
});

it("bounds the empty commit that restarts cancelled CI without a fang turn", async () => {
  const step = "creating the empty commit to restart CI";
  const t = await cancelledCI();
  const hooks = join(t.root, "hooks");
  const started = join(t.root, "committing");
  mkdirSync(hooks);
  writeFileSync(
    join(hooks, "pre-commit"),
    `#!/bin/sh
test -e '${started}' && exit 0
touch '${started}'
exec sleep 8
`,
    { mode: 0o755 },
  );
  git(t.code, "config", "core.hooksPath", hooks);
  await t.start();
  await until(() => existsSync(started), 5_000);
  const fang = t.heart.runner.fangOf("app", t.card.id) ?? "";
  expect(chatSays(t.heart, fang, step)).toBe(true);
  expect(t.fake.messages).toHaveLength(0);
  t.expireStep();
  await until(() => t.status() === "blocked" && t.heart.runningCards().length === 0, 4_000);
  expect(t.heart.recovery.get("app", t.card.id)).toMatchObject({
    cause: "stalled",
    reason: expect.stringContaining(step),
    dueAt: expect.any(String),
  });
  await t.advance();
  expect(t.status()).toBe("ready");
  await t.start();
  await t.heart.idle();
  expect(t.status()).toBe("done");
  expect(t.fake.messages.some((m) => m.text.startsWith("Implement this card now"))).toBe(false);
});

it("reports a cancelled-CI retry waiting in the local merge queue until it can push", async () => {
  const t = await cancelledCI();
  const origin = join(t.root, "origin.git");
  git(t.root, "init", "--bare", "-b", "main", origin);
  git(t.code, "remote", "add", "origin", origin);
  git(t.code, "push", "origin", "main");
  const queue = t.heart.runner.localQueue();
  queue.enqueue({ ...t.card, id: "APP-2" }, "earlier", new Date());
  queue.enqueue(t.card, branchName(t.card), new Date());
  try {
    await t.start();
    await until(() => t.heart.runner.fangOf("app", t.card.id) !== null);
    const fang = t.heart.runner.fangOf("app", t.card.id) ?? "";
    const waiting = () =>
      t.heart.sessions
        .messages(fang)
        .filter((message) => message.text.includes("waiting in the local merge queue"));
    await until(() => waiting().length >= 2, 5_000);
    expect(t.fake.messages).toHaveLength(0);
    expect(t.status()).toBe("in_progress");
    expect(t.backend.prs).toHaveLength(0);
  } finally {
    queue.leave("app", "APP-2");
    await t.heart.idle();
  }
  expect(t.status()).toBe("done");
});

it("stops a cancelled-CI retry whose pull request lookup hangs and ignores its late result", async () => {
  const step = "opening the retry pull request";
  const t = await cancelledCI();
  const branch = branchName(t.card);
  const pr = await t.backend.openPullRequest(t.project, t.card, branch);
  t.db.kvSet("pr:app/APP-1", JSON.stringify({ ...pr, branch }));
  let release = () => {};
  const lookup = new Promise<"closed">((resolve) => {
    release = () => resolve("closed");
  });
  const states = vi
    .spyOn(t.backend, "pullRequestState")
    .mockResolvedValueOnce("open")
    .mockReturnValueOnce(lookup);
  const reopen = vi.spyOn(t.backend, "reopenPullRequest");
  const opening = vi.spyOn(t.heart.runner, "pullRequest");
  await t.start();
  await until(() => states.mock.calls.length === 2, 5_000);
  const fang = t.heart.runner.fangOf("app", t.card.id) ?? "";
  expect(chatSays(t.heart, fang, step)).toBe(true);
  expect(t.fake.messages).toHaveLength(0);
  t.expireStep();
  await until(() => t.status() === "blocked" && t.heart.runningCards().length === 0, 4_000);
  release();
  await Promise.allSettled(opening.mock.results.map((result) => result.value));
  expect(reopen).not.toHaveBeenCalled();
  expect(t.heart.recovery.get("app", t.card.id)).toMatchObject({
    cause: "stalled",
    reason: expect.stringContaining(step),
    dueAt: expect.any(String),
  });
});

it("records the pre-turn step in the fang chat while no turn can be sent", async () => {
  const t = await ready();
  const runner = t.heart.runner;
  runner.parkTurns(10 * 60_000);
  try {
    await t.start();
    await until(() => runner.fangOf("app", t.card.id) !== null, 5_000);
    const fang = runner.fangOf("app", t.card.id) ?? "";
    expect(t.status()).toBe("in_progress");
    expect(t.fake.messages).toHaveLength(0);
    expect(chatSays(t.heart, fang, "waiting for the turn gate")).toBe(true);
    const waiting = () =>
      t.heart.sessions.messages(fang).filter((message) => message.text.includes("waiting for the turn gate"));
    await until(() => waiting().length >= 2, 3_000);
    expect(t.status()).toBe("in_progress");
    expect(t.fake.messages).toHaveLength(0);
  } finally {
    runner.parkTurns(null);
  }
  await t.heart.idle();
  expect(t.status()).toBe("done");
});

/** A run that has sent no turn yet, as the runner registers it while it prepares. */
function preparing(t: Awaited<ReturnType<typeof ready>>) {
  const entry = { fang: "fang-1" };
  t.heart.runner.active.set(`app/${t.card.id}`, entry as never);
  preparingRuns.add(entry);
  // The fang session is a stand-in: keep the chat writes away from the sessions table.
  vi.spyOn(t.heart.runner.d, "tell").mockImplementation(() => {});
}

it("stops a resumed run whose status write after the user's answer never returns", async () => {
  const t = await ready();
  preparing(t);
  vi.spyOn(t.heart.sessions, "setState").mockImplementation(() => {});
  vi.spyOn(t.backend, "setStatus").mockImplementation(() => new Promise(() => {}));
  const answer = t.heart.runner.awaitAnswer(t.project, t.card, "fang-1", "Which library?");
  const failed = answer.then(
    () => null,
    (e: unknown) => e,
  );
  t.heart.runner.replyWaiters.get("fang-1")?.("use a");
  await delay(50);
  t.expireStep();
  const error = await failed;
  expect(error).toBeInstanceOf(PreTurnStall);
  expect(String(error)).toContain("resuming the card after the answer");
});

it("stops an out-of-scope stop before the first turn whose scope widening never returns", async () => {
  const t = await ready();
  preparing(t);
  vi.spyOn(t.heart.runner, "keepStopped").mockResolvedValue("");
  vi.spyOn(t.heart.runner, "planScopeRecovery").mockImplementation(() => new Promise(() => {}));
  const stop = t.heart.runner.stop(t.project, t.card, null, t.code, "outside", "out_of_scope", ["x.ts"]).then(
    () => null,
    (e: unknown) => e,
  );
  await delay(50);
  t.expireStep();
  const error = await stop;
  expect(error).toBeInstanceOf(PreTurnStall);
  expect(String(error)).toContain("widening the write scope");
});

it("stops and retries a run whose in-progress write hangs when the checkpointed session cannot be resumed", async () => {
  const t = await ready();
  // A checkpoint that holds a question but no session: the old fang cannot be resumed, so a fresh one starts.
  t.heart.runner.checkpoints.save("app", t.card.id, {
    headSha: null,
    session: null,
    runtimeSessionId: null,
    cwd: t.code,
    reason: "SIGTERM",
    question: "Which library?",
    at: "2026-12-08T10:00:00Z",
  });
  const apply = t.backend.setStatus.bind(t.backend);
  const write = vi.spyOn(t.backend, "setStatus").mockImplementation((...args) => {
    if (args[2] === "in_progress") return new Promise(() => {});
    return apply(...args);
  });
  await t.start();
  await until(() => write.mock.calls.some((c) => c[2] === "in_progress"), 3_000);
  expect(t.fake.messages).toHaveLength(0);
  t.expireStep();
  await until(
    () => write.mock.calls.some((c) => c[2] === "blocked") && t.heart.runningCards().length === 0,
    10_000,
  );
  expect(t.heart.recovery.get("app", t.card.id)).toMatchObject({
    cause: "stalled",
    reason: expect.stringContaining("marking the card in progress"),
    dueAt: expect.any(String),
  });
  // The automatic retry takes effect: the card returns to Ready and the next run, whose write lands, finishes it.
  write.mockImplementation((...args) => apply(...args));
  for (let i = 0; i < 10 && t.status() !== "ready"; i++) await t.advance();
  expect(t.status()).toBe("ready");
  await t.start();
  await t.heart.idle();
  expect(t.status()).toBe("done");
});

it("awaits no in-progress or review status write before the first turn without the preparation bound", () => {
  const dir = join(__dirname, "../pipeline/runner");
  for (const file of ["run.ts", "turns.ts"]) {
    const lines = readFileSync(join(dir, file), "utf8").split("\n");
    lines.forEach((line, i) => {
      if (!/setCardStatus\(project, card, "(in_progress|review)"/.test(line)) return;
      const context = lines.slice(Math.max(0, i - 3), i + 1).join("\n");
      expect(context, `${file}:${i + 1} is a pre-turn status write outside prepare/prepareTurn`).toMatch(
        /prepare(Turn)?\(/,
      );
    });
  }
});

it("keeps the stalled stop's retry when an out-of-scope widening lands after the deadline", async () => {
  const t = await ready();
  preparing(t);
  vi.spyOn(t.heart.runner, "keepStopped").mockResolvedValue("");
  let land = () => {};
  vi.spyOn(t.heart.runner, "planScopeRecovery").mockImplementation(
    () =>
      new Promise((resolve) => {
        land = () => {
          // As the real helper does: it records its own plan when it finishes.
          const plan = t.heart.recovery.plan("app", t.card.id, "out_of_scope");
          t.heart.recovery.record("app", t.card.id, "out_of_scope", "outside", plan);
          resolve(plan);
        };
      }),
  );
  const stop = t.heart.runner.stop(t.project, t.card, null, t.code, "outside", "out_of_scope", ["x.ts"]).then(
    () => null,
    (e: unknown) => e,
  );
  await delay(50);
  t.expireStep();
  expect(await stop).toBeInstanceOf(PreTurnStall);
  // What the run does next: a stalled stop that plans the retry.
  await t.heart.runner.stop(t.project, t.card, null, t.code, "stalled", "stalled", [], "", undefined, true);
  expect(t.heart.recovery.get("app", t.card.id)).toMatchObject({
    cause: "stalled",
    dueAt: expect.any(String),
  });
  land();
  await delay(50);
  expect(t.heart.recovery.get("app", t.card.id)).toMatchObject({
    cause: "stalled",
    reason: "stalled",
    dueAt: expect.any(String),
  });
});

it("releases a run cancelled during a pre-turn stall while the cancelled write waits", async () => {
  const t = await ready();
  preparing(t);
  const keep = vi.spyOn(t.heart.runner, "keepStopped").mockResolvedValue("kept");
  vi.spyOn(t.heart.runner, "cancelledWhy").mockReturnValue("The user cancelled it.");
  vi.spyOn(t.backend, "setStatus").mockImplementation(() => new Promise(() => {}));
  const outcome = await t.heart.runner.cancelled(t.project, t.card, "fang-1", t.code, true);
  expect(outcome).toBe("cancelled");
  expect(keep).not.toHaveBeenCalled();
  const told = vi.mocked(t.heart.runner.d.tell).mock.calls.map((c) => String(c[2]));
  expect(told.some((m) => m.includes("cancelling the card is waiting on GitHub"))).toBe(true);
});
