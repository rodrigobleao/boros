/** A worktree removal the process's end cuts short leaves files missing, which are no work of the card (FIX-146). */
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approve, git, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import { Git } from "../git";
import type { StartOptions } from "../runtimes/types";

afterEach(async () => {
  vi.restoreAllMocks();
  stopHeart();
});

const BRANCH = "feat/APP-1-card-app-1";
const TRACKED = "kept.txt";

/**
 * A card whose first run ends blocked and then loses its worktree to a removal that does `removal` to the folder:
 * the heart could not rest it, as when a shutdown kills its git commands.
 */
async function afterRemoval(removal: (worktree: string) => Promise<void>) {
  let headAction: unknown = null;
  let runs = 0;
  const seen: { file: boolean; status: string }[] = [];
  const env = setup({
    respond: (opts: StartOptions) => {
      if (opts.level === "planner")
        return headAction ? `\`\`\`boros-action\n${JSON.stringify(headAction)}\n\`\`\`` : "ok";
      if (opts.level === "investigator") return approve;
      if (runs++ === 0) {
        // Set during the run, so the removal they catch is the one that ends it.
        vi.spyOn(Git.prototype, "rest").mockRejectedValueOnce(new Error("git was killed"));
        // Only git's own removal is replaced: what Git.removeWorktree records and finishes around it stays.
        const real = Git.prototype.tryRun;
        const spy = vi.spyOn(Git.prototype, "tryRun").mockImplementation(async function (this: Git, ...args) {
          if (args[1] !== "remove") return real.apply(this, args);
          spy.mockRestore();
          await removal(opts.cwd);
          return { ok: false, out: "" };
        });
        return report("blocked", { summary: "a tool is missing" });
      }
      seen.push({
        file: existsSync(join(opts.cwd, TRACKED)),
        status: git(opts.cwd, "status", "--porcelain"),
      });
      writeFileSync(join(opts.cwd, "more.txt"), "more\n");
      return report("done");
    },
  });
  writeFileSync(join(env.code, TRACKED), "tracked\n");
  git(env.code, "add", "-A");
  git(env.code, "commit", "-qm", "a tracked file");
  const head = env.heart.head("app");
  const say = async (action: unknown) => {
    headAction = action;
    await env.heart.chat(head.id, "do it");
    headAction = null;
  };
  const bite = async () => {
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
  };
  const worktree = join(env.paths.worktrees, "app", "APP-1");

  await say({ action: "create_cards", cards: [newCard("APP-1")] });
  await bite();

  const checkpoint = async () => {
    const project = env.heart.projects.list().find((p) => p.slug === "app");
    const card = env.backend.cards.get("app/APP-1");
    if (!project || !card) throw new Error("no card to checkpoint");
    await env.heart.runner.checkpoint(project, card, "self-update");
  };
  const retry = async () => {
    await say({ action: "retry_card", card: "APP-1", reason: "try again" });
    await bite();
  };
  const tip = () => git(env.code, "rev-parse", BRANCH).trim();
  return { ...env, worktree, seen, checkpoint, retry, tip };
}

/** The removal deletes a tracked file and the process ends. */
const cutShort = async (worktree: string) => {
  rmSync(join(worktree, TRACKED));
  throw new Error("killed");
};

describe("a worktree removal cut short", () => {
  it("commits no deletion, and the next run starts on a whole worktree", async () => {
    const t = await afterRemoval(cutShort);
    const before = t.tip();

    await t.retry();

    expect(t.seen).toEqual([{ file: true, status: "" }]);
    expect(git(t.code, "log", "--diff-filter=D", "--format=%s", `${before}..${BRANCH}`)).toBe("");
  });

  it("is not committed by a checkpoint", async () => {
    const t = await afterRemoval(cutShort);
    const before = t.tip();

    await t.checkpoint();

    expect(t.tip()).toBe(before);
  });

  it("does not hide the work of a worktree added later into the same folder", async () => {
    const t = await afterRemoval(async (worktree) => {
      for (const name of readdirSync(worktree)) rmSync(join(worktree, name), { recursive: true });
      throw new Error("killed");
    });
    git(t.code, "worktree", "prune");
    git(t.code, "worktree", "add", "-q", t.worktree, BRANCH);
    writeFileSync(join(t.worktree, "new.txt"), "new\n");

    await t.checkpoint();

    expect(git(t.code, "show", `${BRANCH}:new.txt`)).toBe("new\n");
  });

  it("does not hide the work of a worktree whose .git file reuses the removed one's inode", async () => {
    const t = await afterRemoval(async (worktree) => {
      for (const name of readdirSync(worktree)) rmSync(join(worktree, name), { recursive: true });
      throw new Error("killed");
    });
    git(t.code, "worktree", "prune");
    git(t.code, "worktree", "add", "-q", t.worktree, BRANCH);
    writeFileSync(join(t.worktree, "new.txt"), "new\n");
    // Linux gives a new file the inode just freed, so the record names the new .git file's; APFS never does.
    const record = `${t.worktree}.boros-removing`;
    const [folder, , ...rest] = readFileSync(record, "utf8").split(":");
    const reused = String(statSync(join(t.worktree, ".git")).ino);
    writeFileSync(record, [folder, reused, ...rest].join(":"));

    await t.checkpoint();

    expect(git(t.code, "show", `${BRANCH}:new.txt`)).toBe("new\n");
  });

  it("is still recognised from a record that names only inodes", async () => {
    const t = await afterRemoval(cutShort);
    const before = t.tip();
    // What an earlier release of the heart wrote: the update that restarts it is what cuts removals short.
    const record = `${t.worktree}.boros-removing`;
    writeFileSync(record, readFileSync(record, "utf8").split(":").slice(0, 2).join(":"));

    await t.checkpoint();

    expect(t.tip()).toBe(before);
  });
});

describe("a worktree removal git does not complete", () => {
  it("leaves no folder behind", async () => {
    const t = await afterRemoval(async () => {});

    expect(existsSync(t.worktree)).toBe(false);
  });
});
