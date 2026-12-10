/** A run that ends without finishing its card never loses its work (FIX-137). */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approve, git, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import type { StartOptions } from "../runtimes/types";

afterEach(stopHeart);

const BRANCH = "feat/APP-1-card-app-1";

/** One card, bitten once; `fang` plays each fang turn, numbered from 1. */
async function oneCard(
  fang: (cwd: string, run: number, env: ReturnType<typeof setup>) => string,
  { before }: { before?: (env: ReturnType<typeof setup>) => void } = {},
) {
  let runs = 0;
  let headAction: unknown = null;
  const env: ReturnType<typeof setup> = setup({
    respond: (opts: StartOptions) => {
      if (opts.level === "planner")
        return headAction ? `\`\`\`boros-action\n${JSON.stringify(headAction)}\n\`\`\`` : "ok";
      if (opts.level === "investigator") return approve;
      return fang(opts.cwd, ++runs, env);
    },
  });
  before?.(env);
  const notified: { title: string; body: string }[] = [];
  const notify = env.heart.notify.bind(env.heart);
  env.heart.notify = (event, title, body, url) => {
    notified.push({ title, body });
    return notify(event, title, body, url);
  };
  const head = env.heart.head("app");
  headAction = { action: "create_cards", cards: [newCard("APP-1")] };
  await env.heart.chat(head.id, "do it");
  headAction = null;
  const bite = async () => {
    await env.heart.command("app", "bite");
    await env.heart.idle();
  };
  await bite();
  const worktree = join(env.paths.worktrees, "app", "APP-1");
  const status = () => env.backend.cards.get("app/APP-1")?.status;
  const blockedBody = () => notified.filter((n) => n.title === "APP-1 blocked").at(-1)?.body ?? "";
  return { ...env, head, bite, worktree, status, notified, blockedBody };
}

const write = (cwd: string, file: string, text: string) => {
  mkdirSync(join(cwd, "src"), { recursive: true });
  writeFileSync(join(cwd, file), text);
};

describe("a run that ends blocked", () => {
  it("keeps uncommitted and staged work on the card's branch, and says where", async () => {
    const t = await oneCard((cwd) => {
      write(cwd, "src/staged.ts", "staged\n");
      git(cwd, "add", "src/staged.ts");
      write(cwd, "src/loose.ts", "loose\n");
      return report("blocked", { summary: "a tool is missing" });
    });

    expect(t.status()).toBe("blocked");
    // The worktree stays for the next run, clean and detached: the work is on the branch, which is free.
    expect(git(t.worktree, "status", "--porcelain")).toBe("");
    expect(git(t.worktree, "branch", "--show-current")).toBe("");
    expect(git(t.code, "show", `${BRANCH}:src/staged.ts`)).toBe("staged\n");
    expect(git(t.code, "show", `${BRANCH}:src/loose.ts`)).toBe("loose\n");
    expect(t.blockedBody()).toContain(`Unfinished work was kept on branch \`${BRANCH}\``);
  });

  it("keeps the work of a run that crashed", async () => {
    const t = await oneCard(
      (cwd) => {
        write(cwd, "src/loose.ts", "loose\n");
        return report("done");
      },
      {
        before: (env) => {
          env.backend.openPullRequest = async () => {
            throw new Error("no pull request today");
          };
        },
      },
    );

    expect(t.status()).toBe("blocked");
    expect(git(t.code, "show", `${BRANCH}:src/loose.ts`)).toBe("loose\n");
    expect(t.blockedBody()).toContain(BRANCH);
  });

  it("keeps work whose commit a hook refuses on a ref, and gives it back to the next run", async () => {
    const seen: string[] = [];
    const t = await oneCard(
      (cwd, run) => {
        if (run === 1) write(cwd, "src/loose.ts", "loose\n");
        else seen.push(readFileSync(join(cwd, "src/loose.ts"), "utf8"));
        return report("blocked", { summary: "a tool is missing" });
      },
      {
        before: (env) => {
          writeFileSync(join(env.code, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
        },
      },
    );

    expect(t.blockedBody()).toContain(`ref \`refs/boros/kept/${BRANCH}\``);
    expect(git(t.code, "show", `refs/boros/kept/${BRANCH}:src/loose.ts`)).toBe("loose\n");

    await t.heart.retryCard("app", "APP-1", "the tool is installed");
    await t.bite();

    expect(seen).toEqual(["loose\n"]);
  });

  it("does not remove a worktree whose work cannot be kept, and reports the card and the path", async () => {
    let unreadable = "";
    const t = await oneCard((cwd) => {
      write(cwd, "src/secret.ts", "only copy\n");
      unreadable = join(cwd, "src/secret.ts");
      chmodSync(unreadable, 0o000);
      return report("blocked", { summary: "a tool is missing" });
    });

    expect(t.status()).toBe("blocked");
    expect(existsSync(unreadable)).toBe(true);
    const problem = t.notified.find((n) => n.title === "Could not keep APP-1's work");
    expect(problem?.body).toContain(t.worktree);
    expect(t.blockedBody()).toContain(t.worktree);
    chmodSync(unreadable, 0o644);
  });
});

describe("a run stopped in the middle of resolving conflicts", () => {
  /** The first run commits a.ts and b.ts on the card's branch, then main changes both: its retry must rebase. */
  async function conflicting(resolve: (cwd: string) => void, then: (cwd: string) => string) {
    const t = await oneCard((cwd, run) => {
      if (run === 1) {
        write(cwd, "src/a.ts", "card a\n");
        write(cwd, "src/b.ts", "card b\n");
        return report("blocked", { summary: "a tool is missing" });
      }
      if (run === 2) {
        resolve(cwd);
        return report("blocked", { summary: "b needs a person" });
      }
      return then(cwd);
    });
    write(t.code, "src/a.ts", "main a\n");
    write(t.code, "src/b.ts", "main b\n");
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "another card");
    return t;
  }

  /** Retry the card the way an automatic retry of a conflict does, so the run rebases first. */
  async function retryForConflict(t: Awaited<ReturnType<typeof oneCard>>) {
    const project = t.heart.projects.list()[0];
    const card = t.backend.cards.get("app/APP-1");
    if (!project || !card) throw new Error("no card");
    await t.heart.runner.prepareRetry(project, card, "it conflicts", "branch", {
      cause: "conflict",
      blocked: "conflicts",
    });
    await t.heart.setCardStatus(project, card, "ready");
    await t.bite();
  }

  it("gets the staged resolution back in the next run instead of resolving it again", async () => {
    let left = "";
    let resolved = "";
    const t = await conflicting(
      (cwd) => {
        write(cwd, "src/a.ts", "main a and card a\n");
        git(cwd, "add", "src/a.ts");
      },
      (cwd) => {
        resolved = readFileSync(join(cwd, "src/a.ts"), "utf8");
        left = git(cwd, "diff", "--name-only", "--diff-filter=U");
        write(cwd, "src/b.ts", "main b and card b\n");
        return report("done");
      },
    );

    await retryForConflict(t);
    expect(t.status()).toBe("blocked");
    expect(t.blockedBody()).toContain(`refs/boros/kept/${BRANCH}`);

    await retryForConflict(t);

    expect(resolved).toBe("main a and card a\n");
    expect(left.trim()).toBe("src/b.ts");
    expect(t.status()).toBe("done");
    expect(git(t.code, "show", `${BRANCH}:src/a.ts`)).toBe("main a and card a\n");
  });
});
