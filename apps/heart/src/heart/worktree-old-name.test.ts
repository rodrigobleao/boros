/** A card's branch still checked out in a worktree under another folder name must not crash its next run. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approve, git, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import type { StartOptions } from "../runtimes/types";

afterEach(async () => {
  vi.restoreAllMocks();
  stopHeart();
});

const BRANCH = "feat/APP-1-card-app-1";

/** A card whose first run ends blocked and whose second run reports `second`; returns what the second run saw. */
async function blockedCard() {
  let headAction: unknown = null;
  let run = 0;
  const seen: { cwd: string; file: string | null }[] = [];
  const env = setup({
    respond: (opts: StartOptions) => {
      if (opts.level === "planner")
        return headAction ? `\`\`\`boros-action\n${JSON.stringify(headAction)}\n\`\`\`` : "ok";
      if (opts.level === "investigator") return approve;
      if (run++ === 0) return report("blocked", { summary: "stop" });
      const file = join(opts.cwd, "src/kept.ts");
      seen.push({ cwd: opts.cwd, file: existsSync(file) ? readFileSync(file, "utf8") : null });
      return report("done");
    },
  });
  const comments: string[] = [];
  const comment = env.backend.comment.bind(env.backend);
  env.backend.comment = async (project, card, body) => {
    comments.push(body);
    return comment(project, card, body);
  };
  const head = env.heart.head("app");
  const say = async (action: unknown) => {
    headAction = action;
    await env.heart.chat(head.id, "do it");
    headAction = null;
  };
  await say({ action: "create_cards", cards: [newCard("APP-1")] });
  await env.heart.command("app", "bite", "APP-1");
  await env.heart.idle();
  const retry = async () => {
    await say({ action: "retry_card", card: "APP-1", reason: "again" });
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
  };
  /** Moves the card's rested worktree away and puts the branch in `name`'s folder, with uncommitted work. */
  const holdUnder = (name: string) => {
    const mine = join(env.paths.worktrees, "app", "APP-1");
    git(env.code, "worktree", "remove", "--force", mine);
    const old = join(env.paths.worktrees, "app", name);
    mkdirSync(dirname(old), { recursive: true });
    git(env.code, "worktree", "add", old, BRANCH);
    mkdirSync(join(old, "src"), { recursive: true });
    writeFileSync(join(old, "src/kept.ts"), "uncommitted\n");
    return old;
  };
  return {
    ...env,
    retry,
    holdUnder,
    seen,
    comments,
    status: () => env.backend.cards.get("app/APP-1")?.status,
  };
}

describe("a card's branch checked out under another folder name", () => {
  it("moves a worktree left under an older card id to the new path without losing its work", async () => {
    const t = await blockedCard();
    const old = t.holdUnder("OLD-9");
    t.db.run("INSERT INTO card_aliases (project, alias, id) VALUES ('app', 'OLD-9', 'APP-1')");

    await t.retry();

    expect(t.status()).toBe("done");
    expect(t.seen[0]?.cwd).toBe(join(t.paths.worktrees, "app", "APP-1"));
    expect(t.seen[0]?.file).toBe("uncommitted\n");
    expect(existsSync(old)).toBe(false);
  });

  it("leaves a worktree something else uses untouched and fails the start naming it", async () => {
    const t = await blockedCard();
    const other = t.holdUnder("OTHER-3");

    await t.retry();

    expect(t.seen).toEqual([]);
    expect(t.status()).not.toBe("done");
    expect(git(other, "branch", "--show-current").trim()).toBe(BRANCH);
    expect(readFileSync(join(other, "src/kept.ts"), "utf8")).toBe("uncommitted\n");
    expect(t.comments.join("\n")).toContain(other);
  });
});
