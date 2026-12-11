/** A card worktree whose repository is gone is set aside and recreated from the card's branch (FIX-130). */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approve, git, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import type { StartOptions } from "../runtimes/types";

afterEach(stopHeart);

const BRANCH = "feat/APP-1-card-app-1";

const write = (root: string, file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};

describe("a card worktree whose .git file points to a missing repository", () => {
  it("is recreated from the remote branch, and its files are kept in a folder named on the issue", async () => {
    let headAction: unknown = null;
    const seen: { work: string; loose: boolean }[] = [];
    const env = setup({
      respond: (opts: StartOptions) => {
        if (opts.level === "planner")
          return headAction ? `\`\`\`boros-action\n${JSON.stringify(headAction)}\n\`\`\`` : "ok";
        if (opts.level === "investigator") return approve;
        seen.push({
          work: readFileSync(join(opts.cwd, "src/work.ts"), "utf8"),
          loose: existsSync(join(opts.cwd, "src/loose.ts")),
        });
        write(opts.cwd, "src/more.ts", "more\n");
        return report("done");
      },
    });
    const comments: string[] = [];
    const comment = env.backend.comment.bind(env.backend);
    env.backend.comment = async (project, card, body) => {
      comments.push(body);
      return comment(project, card, body);
    };

    // The card's earlier work is on the remote.
    const remote = join(env.root, "origin.git");
    git(env.root, "init", "-q", "--bare", "-b", "main", remote);
    git(env.code, "remote", "add", "origin", remote);
    git(env.code, "push", "-q", "origin", "main");
    git(env.code, "checkout", "-q", "-b", BRANCH);
    write(env.code, "src/work.ts", "pushed\n");
    git(env.code, "add", "-A");
    git(env.code, "commit", "-qm", "earlier work");
    git(env.code, "push", "-q", "origin", BRANCH);
    git(env.code, "checkout", "-q", "main");
    const pushed = git(remote, "rev-parse", BRANCH).trim();

    // Its worktree is left behind with local files, and its gitfile points nowhere.
    const worktree = join(env.paths.worktrees, "app", "APP-1");
    git(env.code, "worktree", "add", "-q", worktree, BRANCH);
    write(worktree, "src/work.ts", "edited, not pushed\n");
    write(worktree, "src/loose.ts", "only copy\n");
    write(worktree, "node_modules/dep/index.js", "installed\n");
    writeFileSync(join(worktree, ".git"), `gitdir: ${join(env.root, "gone/.git/worktrees/APP-1")}\n`);

    const head = env.heart.head("app");
    headAction = { action: "create_cards", cards: [newCard("APP-1")] };
    await env.heart.chat(head.id, "do it");
    headAction = null;
    await env.heart.command("app", "bite");
    await env.heart.idle();

    expect(seen).toEqual([{ work: "pushed\n", loose: false }]);
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
    git(remote, "merge-base", "--is-ancestor", pushed, BRANCH);

    const folder = join(env.paths.worktrees, "..", "salvage", "app");
    const [name] = readdirSync(folder);
    const salvage = join(folder, name ?? "");
    expect(readFileSync(join(salvage, "src/work.ts"), "utf8")).toBe("edited, not pushed\n");
    expect(readFileSync(join(salvage, "src/loose.ts"), "utf8")).toBe("only copy\n");
    expect(existsSync(join(salvage, "node_modules"))).toBe(false);
    expect(comments.find((c) => c.includes(join("salvage", "app", name ?? "")))).toBeDefined();
  });
});
