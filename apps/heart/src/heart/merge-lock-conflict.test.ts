import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, git, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import type { StartOptions } from "../runtimes/types";

afterEach(stopHeart);

const CONFLICT_ASK = "The rebase stopped with conflicts in";

/** A conflict the merge lock finds is resolved in the card's live run (FIX-238). */
describe("a conflict found in the merge lock", () => {
  /**
   * One card on a project with a remote. `fang` answers each fang turn; `review` runs on each review (n from 1),
   * after the early integration before it, so main moving there is found only in the merge lock.
   */
  async function locking(
    fang: (opts: StartOptions, text: string, code: string) => string,
    review: (code: string, n: number) => void,
    card: Partial<Card> = {},
  ) {
    let reviews = 0;
    let code = "";
    const env = setup({
      respond: (opts, text) => {
        if (opts.level === "investigator") {
          review(code, ++reviews);
          return approve;
        }
        mkdirSync(join(opts.cwd, "src"), { recursive: true });
        return fang(opts, text, code);
      },
    });
    code = env.code;
    const remote = join(env.root, "origin.git");
    git(env.root, "init", "-q", "--bare", "-b", "main", remote);
    git(env.code, "remote", "add", "origin", remote);
    git(env.code, "push", "-q", "origin", "main");
    const project = env.heart.projects.get("app");
    await env.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1", card),
        project: "app",
        createdAt: "2026-12-08T00:00:00Z",
        status: "ready",
      }),
    );
    // What the remote branch's src/a.ts holds each time CI is read.
    const ciSaw: string[] = [];
    Object.assign(env.backend, {
      checks: async () => {
        const branch = env.backend.prs[0]?.branch ?? "";
        ciSaw.push(git(remote, "show", `${branch}:src/a.ts`));
        return "none" as const;
      },
    });
    const bite = async () => {
      await env.heart.command("app", "bite", "APP-1");
      await env.heart.idle();
    };
    const status = () => env.backend.cards.get("app/APP-1")?.status;
    const stops = () =>
      env.backend.comments
        .filter((c) => c.card === "APP-1" && c.body.startsWith("### boros stopped this card"))
        .map((c) => c.body);
    const fangs = () => env.fake.sessions.filter((o) => o.level === "executor");
    const asked = () => env.fake.messages.filter((m) => m.text.includes(CONFLICT_ASK)).map((m) => m.text);
    return { ...env, remote, bite, status, stops, fangs, asked, ciSaw, reviews: () => reviews };
  }

  /** Another card merges into main: `files` committed on the main checkout and pushed. */
  function mainMoves(code: string, files: Record<string, string>, message = "feat(APP-9): other") {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(join(code, file, ".."), { recursive: true });
      writeFileSync(join(code, file), text);
    }
    git(code, "add", "-A");
    git(code, "commit", "-qm", message);
    git(code, "push", "-q", "origin", "main");
  }

  const implement = (cwd: string) => writeFileSync(join(cwd, "src/a.ts"), "card\n");

  it("merges in the same run with no agent turn when the squashed branch applies cleanly", async () => {
    const t = await locking(
      (opts, text) => {
        if (text.startsWith("Implement this card now")) {
          // A draft committed, then dropped: a plain rebase stops on it, the squashed change does not touch it.
          const run = (...args: string[]) =>
            execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: opts.cwd });
          writeFileSync(join(opts.cwd, "src/draft.ts"), "draft\n");
          run("add", "-A");
          run("commit", "-qm", "wip: draft");
          rmSync(join(opts.cwd, "src/draft.ts"));
          implement(opts.cwd);
        }
        return report("done");
      },
      (code, n) => {
        if (n === 1) mainMoves(code, { "src/draft.ts": "main\n" });
      },
    );
    await t.bite();
    expect(t.asked()).toHaveLength(0);
    expect(t.fake.messages.filter((m) => m.text.startsWith("Implement this card now"))).toHaveLength(1);
    expect(t.stops()).toHaveLength(0);
    expect(t.status()).toBe("done");
    expect(t.backend.prs[0]?.merged).toBe(true);
    const branch = t.backend.prs[0]?.branch ?? "";
    expect(git(t.remote, "show", `${branch}:src/draft.ts`)).toBe("main\n");
    expect(git(t.remote, "show", `${branch}:src/a.ts`)).toBe("card\n");
  });

  it("has the live fang resolve it, pushes the resolution, waits for CI on it and merges, with no second review", async () => {
    const t = await locking(
      (opts, text) => {
        if (text.startsWith("Implement this card now")) implement(opts.cwd);
        if (text.includes(CONFLICT_ASK)) writeFileSync(join(opts.cwd, "src/a.ts"), "main\ncard\n");
        return report("done");
      },
      (code, n) => {
        if (n === 1) mainMoves(code, { "src/a.ts": "main\n" });
      },
    );
    await t.bite();
    expect(t.fangs()).toHaveLength(1);
    expect(t.asked()).toHaveLength(1);
    expect(t.asked()[0]).toContain("- src/a.ts");
    expect(t.reviews()).toBe(1);
    expect(t.stops()).toHaveLength(0);
    expect(t.status()).toBe("done");
    expect(t.backend.prs[0]?.merged).toBe(true);
    const branch = t.backend.prs[0]?.branch ?? "";
    expect(git(t.remote, "show", `${branch}:src/a.ts`)).toBe("main\ncard\n");
    expect(t.ciSaw.at(-1)).toBe("main\ncard\n");
  });

  it("reviews a resolution that changes files beyond the conflicts before the merge", async () => {
    const t = await locking(
      (opts, text) => {
        if (text.startsWith("Implement this card now")) implement(opts.cwd);
        if (text.includes(CONFLICT_ASK)) {
          writeFileSync(join(opts.cwd, "src/a.ts"), "main\ncard\n");
          writeFileSync(join(opts.cwd, "src/b.ts"), "adapted\n");
        }
        return report("done");
      },
      (code, n) => {
        if (n === 1) mainMoves(code, { "src/a.ts": "main\n" });
      },
    );
    await t.bite();
    expect(t.asked()).toHaveLength(1);
    expect(t.reviews()).toBe(2);
    expect(t.status()).toBe("done");
    expect(t.backend.prs[0]?.merged).toBe(true);
    const branch = t.backend.prs[0]?.branch ?? "";
    expect(git(t.remote, "show", `${branch}:src/b.ts`)).toBe("adapted\n");
  });

  it("stops the card for conflict once the conflict's retries are spent in the run", async () => {
    let moves = 1;
    let code = "";
    const t = await locking(
      (opts, text, c) => {
        code = c;
        if (text.startsWith("Implement this card now")) implement(opts.cwd);
        if (text.includes(CONFLICT_ASK)) {
          writeFileSync(join(opts.cwd, "src/a.ts"), `main ${moves}\ncard\n`);
          // Another card rewrites the same file again before this one merges.
          mainMoves(code, { "src/a.ts": `main ${++moves}\n` }, `feat(APP-9): other ${moves}`);
        }
        return report("done");
      },
      (c, n) => {
        if (n === 1) mainMoves(c, { "src/a.ts": "main 1\n" });
      },
    );
    await t.bite();
    expect(t.fangs()).toHaveLength(1);
    expect(t.asked()).toHaveLength(3);
    expect(t.status()).toBe("blocked");
    expect(t.backend.prs[0]?.merged).toBe(false);
    expect(t.stops()).toHaveLength(1);
    expect(t.stops()[0]).toContain("**Cause:** `conflict`");
  });

  it("stops the card as before, with no agent turn, when the ADR numbers cannot be made unique", async () => {
    const t = await locking(
      (opts, text) => {
        if (text.startsWith("Implement this card now")) {
          implement(opts.cwd);
          mkdirSync(join(opts.cwd, "docs/adr"), { recursive: true });
          writeFileSync(join(opts.cwd, "docs/adr/0002-card.md"), "# 0002. card\n");
        }
        return report("done");
      },
      (code, n) => {
        // Main ends up holding two ADRs numbered 0001 in the folder this card adds to.
        if (n === 1)
          mainMoves(code, {
            "docs/adr/0001-one.md": "# 0001. one\n",
            "docs/adr/0001-two.md": "# 0001. two\n",
          });
      },
      { writeScope: ["src/**", "docs/adr/**"] },
    );
    await t.bite();
    expect(t.asked()).toHaveLength(0);
    expect(t.status()).toBe("blocked");
    expect(t.backend.prs[0]?.merged).toBe(false);
    expect(t.stops().at(-1)).toContain("**Cause:** `conflict`");
  });
});
