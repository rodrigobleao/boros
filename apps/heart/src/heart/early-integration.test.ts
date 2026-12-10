import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, git, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import type { CardsBackend } from "../core/backend";
import type { FakeScript } from "../runtimes/fake";

afterEach(stopHeart);

/** Early integration (FIX-138, ADR 0061): a card's branch sits on the default branch before its PR and each review. */
describe("early integration of a card's branch", () => {
  /** One card on a project with a remote; `card` overrides its fields. */
  async function integrating(script: FakeScript, card: Partial<Card> = {}) {
    // git keeps no empty folder: the fang's worktree gets src/ as any agent would create it.
    const respond = script.respond;
    const env = setup({
      ...script,
      respond: (opts, ...rest) => {
        if (opts.level === "executor") mkdirSync(join(opts.cwd, "src"), { recursive: true });
        return respond ? respond(opts, ...rest) : "";
      },
    });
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
    // What the remote branch holds when the pull request opens.
    const atPr: { branch: string; files: string[] }[] = [];
    const open = env.backend.openPullRequest.bind(env.backend);
    env.backend.openPullRequest = async (...args: Parameters<CardsBackend["openPullRequest"]>) => {
      const branch = args[2];
      const files = git(remote, "ls-tree", "-r", "--name-only", branch).trim().split("\n");
      atPr.push({ branch, files });
      return open(...args);
    };
    const bite = async () => {
      await env.heart.command("app", "bite", "APP-1");
      await env.heart.idle();
    };
    const status = () => env.backend.cards.get("app/APP-1")?.status;
    const comments = () => env.backend.comments.filter((c) => c.card === "APP-1").map((c) => c.body);
    const stops = () => comments().filter((b) => b.startsWith("### boros stopped this card"));
    const fangs = () => env.fake.sessions.filter((o) => o.level === "executor");
    return { ...env, remote, atPr, bite, status, stops, fangs };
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

  it("rebases a branch that fell behind onto the default branch before opening its pull request", async () => {
    let code = "";
    const t = await integrating({
      respond: (opts, text) => {
        if (opts.level === "investigator") return approve;
        if (text.startsWith("Implement this card now")) {
          writeFileSync(join(opts.cwd, "src/card.ts"), "card\n");
          mainMoves(code, { "src/other.ts": "other\n" });
        }
        return report("done");
      },
    });
    code = t.code;
    await t.bite();
    expect(t.atPr).toHaveLength(1);
    expect(t.atPr[0]?.files).toContain("src/other.ts");
    expect(t.atPr[0]?.files).toContain("src/card.ts");
    expect(t.status()).toBe("done");
  });

  it("has the same fang session resolve a conflict before the pull request, without a new fang", async () => {
    let code = "";
    const prompts: string[] = [];
    const t = await integrating({
      respond: (opts, text) => {
        if (opts.level === "investigator") return approve;
        prompts.push(text);
        if (text.startsWith("Implement this card now")) {
          writeFileSync(join(opts.cwd, "src/a.ts"), "card\n");
          mainMoves(code, { "src/a.ts": "main\n" });
        }
        if (text.includes("The rebase stopped with conflicts in"))
          writeFileSync(join(opts.cwd, "src/a.ts"), "main\ncard\n");
        return report("done");
      },
    });
    code = t.code;
    await t.bite();
    expect(t.fangs()).toHaveLength(1);
    const conflict = prompts.find((p) => p.includes("The rebase stopped with conflicts in")) ?? "";
    expect(conflict).toContain("- src/a.ts");
    // The fang's instructions do not hold the protocol on a first run: it comes with the conflicts.
    expect(conflict).toContain("# Conflict protocol");
    expect(t.atPr).toHaveLength(1);
    const branch = t.atPr[0]?.branch ?? "";
    expect(git(t.remote, "show", `${branch}:src/a.ts`)).toBe("main\ncard\n");
    expect(t.stops()).toHaveLength(0);
    expect(t.status()).toBe("done");
  });

  it("blocks the card for conflict with the fang's report as the reason when it cannot resolve it", async () => {
    let code = "";
    const t = await integrating({
      respond: (opts, text) => {
        if (opts.level === "investigator") return approve;
        if (text.startsWith("Implement this card now")) {
          writeFileSync(join(opts.cwd, "src/a.ts"), "card\n");
          mainMoves(code, { "src/a.ts": "main\n" });
        }
        if (text.includes("The rebase stopped with conflicts in"))
          return report("blocked", { summary: "main rewrote the parser this card extends" });
        return report("done");
      },
    });
    code = t.code;
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.atPr).toHaveLength(0);
    expect(t.stops().at(-1)).toContain("**Cause:** `conflict`");
    expect(t.stops().at(-1)).toContain("main rewrote the parser this card extends");
  });

  it("rebases again before the next review round, and reviews the change against the default branch it sits on", async () => {
    let code = "";
    let reviews = 0;
    const onMain: boolean[] = [];
    const diffs: string[] = [];
    const t = await integrating({
      respond: (opts, text) => {
        if (opts.level === "investigator") {
          if (!text.startsWith("Review the change now")) return "no verification";
          reviews++;
          onMain.push(
            git(opts.cwd, "rev-list", "--count", "HEAD..origin/main").trim() === "0" &&
              git(opts.cwd, "ls-files", "src/main.ts").trim() !== "",
          );
          diffs.push(opts.instructions);
          if (reviews === 1) {
            // Another card merges while this round runs.
            mainMoves(code, { "src/main.ts": "main\n" });
            return '```boros-verdict\n{"verdict":"request_changes","findings":["src/card.ts: say more"]}\n```';
          }
          return approve;
        }
        if (text.startsWith("Implement this card now"))
          writeFileSync(join(opts.cwd, "src/card.ts"), "card\n");
        if (text.includes("The review requested changes"))
          writeFileSync(join(opts.cwd, "src/card.ts"), "card, more\n");
        return report("done");
      },
    });
    code = t.code;
    await t.bite();
    expect(reviews).toBe(2);
    expect(onMain).toEqual([false, true]);
    // The second diff is the card's own change on top of the default branch, not main's change.
    expect(diffs[1]).toContain("card, more");
    expect(diffs[1]).not.toContain("+main");
    expect(t.status()).toBe("done");
  });

  it("renumbers a new migration in the rebase before the review, as the merge does", async () => {
    let code = "";
    const t = await integrating(
      {
        respond: (opts, text) => {
          if (opts.level === "investigator") return approve;
          if (text.startsWith("Implement this card now")) {
            writeFileSync(join(opts.cwd, "db/migrations/0002-card.ts"), "export default { version: 2 };\n");
            writeFileSync(
              join(opts.cwd, "db/migrations.ts"),
              'import "./migrations/0001-init";\nimport "./migrations/0002-card";\n',
            );
            mainMoves(code, {
              "db/migrations/0002-other.ts": "export default { version: 2 };\n",
              "db/migrations.ts": 'import "./migrations/0001-init";\nimport "./migrations/0002-other";\n',
            });
          }
          return report("done");
        },
      },
      { writeScope: ["db/**"] },
    );
    code = t.code;
    mainMoves(
      code,
      {
        "db/migrations/0001-init.ts": "export default { version: 1 };\n",
        "db/migrations.ts": 'import "./migrations/0001-init";\n',
      },
      "chore: migrations",
    );
    await t.bite();
    const files = t.atPr[0]?.files ?? [];
    expect(files).toContain("db/migrations/0002-other.ts");
    expect(files).toContain("db/migrations/0003-card.ts");
    expect(files).not.toContain("db/migrations/0002-card.ts");
    const branch = t.atPr[0]?.branch ?? "";
    expect(git(t.remote, "show", `${branch}:db/migrations/0003-card.ts`)).toContain("version: 3");
    expect(t.status()).toBe("done");
  });
});
