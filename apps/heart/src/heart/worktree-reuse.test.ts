/** A card's next run takes over the worktree its last run left, with its installed dependencies (HEART-111). */
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approve, git, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import { Git } from "../git";
import type { StartOptions } from "../runtimes/types";

afterEach(async () => {
  vi.restoreAllMocks();
  stopHeart();
});

const BRANCH = "feat/APP-1-card-app-1";
const MARKER = "node_modules/dep/marker.js";

const write = (root: string, file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};

const stamp = (file: string) => {
  const s = statSync(file);
  return { ino: s.ino, mtimeMs: s.mtimeMs };
};

/** A heart with one card; `runs` are the fang's turns, one per run. */
async function oneCard(runs: ((cwd: string) => string)[], extra: { remote?: boolean } = {}) {
  let headAction: unknown = null;
  let run = 0;
  const env = setup({
    respond: (opts: StartOptions) => {
      if (opts.level === "planner")
        return headAction ? `\`\`\`boros-action\n${JSON.stringify(headAction)}\n\`\`\`` : "ok";
      if (opts.level === "investigator") return approve;
      const turn = runs[run++];
      return turn ? turn(opts.cwd) : report("blocked", { summary: "no more turns" });
    },
  });
  write(env.code, ".gitignore", "node_modules\ndist\n");
  git(env.code, "add", "-A");
  git(env.code, "commit", "-qm", "ignore build output");
  if (extra.remote) {
    const remote = join(env.root, "origin.git");
    git(env.root, "init", "-q", "--bare", "-b", "main", remote);
    git(env.code, "remote", "add", "origin", remote);
    git(env.code, "push", "-q", "origin", "main");
  }
  const head = env.heart.head("app");
  const say = async (action: unknown) => {
    headAction = action;
    await env.heart.chat(head.id, "do it");
    headAction = null;
  };
  await say({ action: "create_cards", cards: [newCard("APP-1")] });
  const bite = async () => {
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
  };
  const retry = async (from?: "scratch") => {
    await say({ action: "retry_card", card: "APP-1", reason: "try again", ...(from ? { from } : {}) });
    await bite();
  };
  const worktree = join(env.paths.worktrees, "app", "APP-1");
  const status = () => env.backend.cards.get("app/APP-1")?.status;
  return { ...env, say, bite, retry, worktree, status };
}

/** A first run that installs dependencies, builds, leaves uncommitted work and ends blocked. */
const stopsWithWork = (cwd: string) => {
  write(cwd, MARKER, "installed\n");
  write(cwd, "dist/out.js", "built\n");
  write(cwd, "src/work.ts", "unfinished\n");
  return report("blocked", { summary: "a tool is missing" });
};

describe("a card's next run", () => {
  it("keeps node_modules in place and starts on the branch tip, with the last run's work committed", async () => {
    let before: ReturnType<typeof stamp> | null = null;
    let seen: Record<string, unknown> = {};
    const t = await oneCard([
      (cwd) => {
        const out = stopsWithWork(cwd);
        before = stamp(join(cwd, MARKER));
        return out;
      },
      (cwd) => {
        seen = {
          marker: stamp(join(cwd, MARKER)),
          branch: git(cwd, "branch", "--show-current").trim(),
          last: git(cwd, "log", "-1", "--format=%s").trim(),
          work: git(cwd, "show", "HEAD:src/work.ts"),
          clean: git(cwd, "status", "--porcelain"),
          built: existsSync(join(cwd, "dist")),
        };
        write(cwd, "src/more.ts", "more\n");
        return report("done");
      },
    ]);
    await t.bite();
    expect(t.status()).toBe("blocked");
    // Left detached: the branch is free for any other checkout.
    expect(git(t.worktree, "branch", "--show-current").trim()).toBe("");

    await t.retry();

    expect(seen).toEqual({
      marker: before,
      branch: BRANCH,
      last: "wip(APP-1): blocked",
      work: "unfinished\n",
      clean: "",
      built: false,
    });
    expect(t.status()).toBe("done");
    expect(existsSync(t.worktree)).toBe(false);
  });

  it("starts from scratch on the default branch with no file of the old branch, but its dependencies", async () => {
    let seen: Record<string, unknown> = {};
    const t = await oneCard([
      (cwd) => {
        write(cwd, "src/committed.ts", "old\n");
        git(cwd, "add", "-A");
        git(cwd, "commit", "-qm", "old work");
        return stopsWithWork(cwd);
      },
      (cwd) => {
        seen = {
          src: ["src/committed.ts", "src/work.ts", "dist/out.js"].filter((f) => existsSync(join(cwd, f))),
          marker: existsSync(join(cwd, MARKER)),
          head: git(cwd, "rev-parse", "HEAD"),
          clean: git(cwd, "status", "--porcelain"),
          branch: git(cwd, "branch", "--show-current").trim(),
        };
        write(cwd, "src/new.ts", "new\n");
        return report("done");
      },
    ]);
    await t.bite();
    const main = git(t.code, "rev-parse", "main");

    await t.retry("scratch");

    expect(seen).toEqual({ src: [], marker: true, head: main, clean: "", branch: `${BRANCH}-2` });
    expect(git(t.code, "show", `${BRANCH}:src/work.ts`)).toBe("unfinished\n");
  });

  it.each([
    ["was deleted", (worktree: string) => rmSync(worktree, { recursive: true, force: true })],
    [
      "cannot be switched because of a stale lock",
      (worktree: string) => {
        const dir = git(worktree, "rev-parse", "--absolute-git-dir").trim();
        writeFileSync(join(dir, "index.lock"), "");
      },
    ],
  ])("makes the worktree again when it %s", async (_case, damage) => {
    let seen: Record<string, unknown> = {};
    const t = await oneCard([
      stopsWithWork,
      (cwd) => {
        seen = {
          branch: git(cwd, "branch", "--show-current").trim(),
          work: git(cwd, "show", "HEAD:src/work.ts"),
          marker: existsSync(join(cwd, MARKER)),
        };
        write(cwd, "src/more.ts", "more\n");
        return report("done");
      },
    ]);
    await t.bite();
    damage(t.worktree);

    await t.retry();

    expect(seen).toEqual({ branch: BRANCH, work: "unfinished\n", marker: false });
    expect(t.status()).toBe("done");
  });

  it("fetches once from the start of the run to the fang's first turn", async () => {
    let counting = false;
    const fetches: string[] = [];
    const seen: number[] = [];
    const { run, tryRun } = Git.prototype;
    const count = (args: string[]) => {
      if (counting && args[0] === "fetch") fetches.push(args.join(" "));
    };
    vi.spyOn(Git.prototype, "run").mockImplementation(function (this: Git, ...args: string[]) {
      count(args);
      return run.apply(this, args);
    });
    vi.spyOn(Git.prototype, "tryRun").mockImplementation(function (this: Git, ...args: string[]) {
      count(args);
      return tryRun.apply(this, args);
    });
    const turn = (cwd: string) => {
      seen.push(fetches.length);
      counting = false;
      write(cwd, "src/work.ts", `turn ${seen.length}\n`);
      return report("blocked", { summary: "a tool is missing" });
    };
    const t = await oneCard([turn, turn], { remote: true });
    counting = true;
    await t.bite();
    // A second run too, which takes the worktree over.
    fetches.length = 0;
    await t.say({ action: "retry_card", card: "APP-1", reason: "try again" });
    // The retry fetched on its own, before the run.
    fetches.length = 0;
    counting = true;
    await t.bite();

    expect(seen).toEqual([1, 1]);
  });
});
