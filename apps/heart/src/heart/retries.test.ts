import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import type { CardsBackend } from "../core/backend";
import type { Heart } from "../heart";
import type { LockfileExec } from "../pipeline/recovery";
import type { FakeScript } from "../runtimes/fake";
import { createApp } from "../server/app";
import { triageRows } from "./blocked-triage";

afterEach(stopHeart);

/**
 * Wait for blocked-card triage (#1278) to be done with the card's newest stop, and return what it decided. With
 * `takeBack`, the retry it scheduled is taken back, for tests about ADR 0040's own plan rather than triage's.
 */
async function triaged(heart: Heart, takeBack = false, card = "APP-1") {
  const stop = heart.recovery.stops.list("app", card).at(-1)?.id;
  await until(() => triageRows(heart, "app", card).some((r) => r.stopId === stop && r.step === "done"));
  if (takeBack) heart.recovery.clearPending("app", card);
  return triageRows(heart, "app", card).find((r) => r.stopId === stop);
}

describe("retrying a blocked card", () => {
  const BRANCH = "feat/APP-1-card-app-1";

  /**
   * One card whose first fang writes a file and reports blocked; later fangs add another file and finish. `origin`
   * adds a bare remote, so the card has a branch and a pull request there, and the first run is blocked by CI.
   */
  async function blockedCard({
    origin = false,
    later,
  }: {
    origin?: boolean;
    later?: (worktree: string) => void;
  } = {}) {
    let fangs = 0;
    let headAction: unknown = null;
    const env = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return headAction ? `\`\`\`boros-action\n${JSON.stringify(headAction)}\n\`\`\`` : "ok";
        if (opts.level === "investigator") return approve;
        fangs++;
        const first = fangs === 1;
        mkdirSync(join(opts.cwd, "src"), { recursive: true });
        if (first) writeFileSync(join(opts.cwd, "src/first.ts"), "first\n");
        else {
          later?.(opts.cwd);
          writeFileSync(join(opts.cwd, "src/second.ts"), "second\n");
        }
        return first && !origin
          ? report("blocked", { summary: "the build tool is missing" })
          : report("done");
      },
    });
    const remote = join(env.root, "origin.git");
    if (origin) {
      git(env.root, "init", "-q", "--bare", "-b", "main", remote);
      git(env.code, "remote", "add", "origin", remote);
      git(env.code, "push", "-q", "origin", "main");
      let checks = 0;
      env.backend.checks = async () => (++checks === 1 ? ("failure" as never) : "none");
    }
    const head = env.heart.head("app");
    const say = async (action: unknown) => {
      headAction = action;
      await env.heart.chat(head.id, "do it");
      headAction = null;
    };
    await say({ action: "create_cards", cards: [newCard("APP-1")] });
    await env.heart.command("app", "bite");
    await env.heart.idle();
    const { app } = createApp({
      heart: env.heart,
      settings: env.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(env.root, "no-ui"),
      settingsRepo: env.paths.settingsRepo,
    });
    const retry = (body?: unknown) =>
      app.request("/api/cards/app/APP-1/retry", {
        method: "POST",
        body: body ? JSON.stringify(body) : undefined,
        headers: { "content-type": "application/json" },
      });
    const rerun = async () => {
      await env.heart.command("app", "bite");
      await env.heart.idle();
    };
    const status = () => env.backend.cards.get("app/APP-1")?.status;
    const brief = () => env.fake.sessions.filter((o) => o.level === "executor").at(-1)?.instructions ?? "";
    const files = () => git(env.code, "ls-tree", "-r", "--name-only", BRANCH);
    return { ...env, remote, head, say, retry, rerun, status, brief, files };
  }

  it("resumes on its existing branch, telling the new fang why", async () => {
    const t = await blockedCard();
    expect(t.status()).toBe("blocked");
    expect((await t.retry({ reason: "the tool is installed now" })).status).toBe(200);
    expect(t.status()).toBe("ready");
    expect(t.backend.comments.at(-1)?.body).toContain("the tool is installed now");
    expect(t.backend.comments.at(-1)?.body).toContain(`continues on branch \`${BRANCH}\``);

    await t.rerun();
    expect(t.status()).toBe("done");
    expect(t.brief()).toContain("**Why it was blocked:** the build tool is missing");
    expect(t.brief()).toContain("**Why it is retried:** the tool is installed now");
    expect(t.files()).toContain("src/first.ts");
    expect(t.files()).toContain("src/second.ts");
  });

  it("keeps the pull request and its branch after CI failed", async () => {
    const t = await blockedCard({ origin: true });
    expect(t.status()).toBe("blocked");
    expect((await t.retry()).status).toBe(200);
    await t.rerun();
    expect(t.status()).toBe("done");
    expect(t.brief()).toContain("CI failed on the pull request.");
    expect(t.backend.prs).toHaveLength(1);
    expect(t.backend.prs[0]?.merged).toBe(true);
    const pushed = git(t.remote, "ls-tree", "-r", "--name-only", BRANCH);
    expect(pushed).toContain("src/first.ts");
    expect(pushed).toContain("src/second.ts");
  });

  it("finds the pull request opened before the heart recorded them", async () => {
    const t = await blockedCard({ origin: true });
    t.db.run("DELETE FROM kv WHERE key = 'pr:app/APP-1'");
    const before = git(t.remote, "rev-parse", BRANCH).trim();
    git(t.remote, "update-ref", "refs/pull/7/head", before);
    t.backend.openPullRequest = async () => {
      // As on GitHub, the push has already moved the pull request's head by the time it is asked for.
      const pushed = git(t.remote, "rev-parse", BRANCH).trim();
      expect(pushed).not.toBe(before);
      git(t.remote, "update-ref", "refs/pull/7/head", pushed);
      throw new Error("Validation Failed: A pull request already exists for me:branch.");
    };
    const merged: number[] = [];
    t.backend.merge = async (_p, _c, pr) => {
      merged.push(pr);
    };
    await t.retry();
    await t.rerun();
    expect(t.status()).toBe("done");
    expect(merged).toEqual([7]);
  });

  const rename = (t: Awaited<ReturnType<typeof blockedCard>>) => {
    const card = t.backend.cards.get("app/APP-1");
    if (!card) throw new Error("APP-1 is missing");
    t.backend.cards.set("app/APP-1", { ...card, title: "Renamed on GitHub" });
  };

  it("resumes on its earlier branch when the title changed while it was blocked", async () => {
    const t = await blockedCard();
    rename(t);
    await t.retry();
    expect(t.backend.comments.at(-1)?.body).toContain(`continues on branch \`${BRANCH}\``);
    await t.rerun();
    expect(t.status()).toBe("done");
    expect(t.files()).toContain("src/first.ts");
    expect(t.files()).toContain("src/second.ts");
  });

  it("resumes on its earlier branch when the title changed after the retry was requested", async () => {
    const t = await blockedCard();
    await t.retry();
    rename(t);
    await t.rerun();
    expect(t.status()).toBe("done");
    expect(t.files()).toContain("src/first.ts");
    expect(t.files()).toContain("src/second.ts");
  });

  it("finds the branch of a renamed card by its pull request when no run recorded it", async () => {
    const t = await blockedCard({ origin: true });
    t.db.run("DELETE FROM kv WHERE key = 'branch:app/APP-1'");
    rename(t);
    await t.retry();
    await t.rerun();
    expect(t.status()).toBe("done");
    expect(t.backend.prs).toHaveLength(1);
    expect(git(t.remote, "ls-tree", "-r", "--name-only", BRANCH)).toContain("src/second.ts");
  });

  it("starts from the default branch when its branch is gone, and says so on the issue", async () => {
    const t = await blockedCard();
    git(t.code, "branch", "-D", BRANCH);
    expect((await t.retry()).status).toBe(200);
    expect(t.backend.comments.at(-1)?.body).toContain("no longer exists: it starts again from the default");
    await t.rerun();
    expect(t.status()).toBe("done");
    expect(t.brief()).toContain("earlier branch no longer exists");
    expect(t.files()).not.toContain("src/first.ts");
    expect(t.files()).toContain("src/second.ts");
  });

  it("rejects a card that is not blocked, naming its status, and changes nothing", async () => {
    const t = await blockedCard();
    await t.retry();
    const comments = t.backend.comments.length;
    const res = await t.retry({ reason: "again" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("APP-1 is ready, not blocked");
    expect(t.status()).toBe("ready");
    expect(t.backend.comments).toHaveLength(comments);
  });

  it("does the same through the head's action, at once, and an undo cancels it", async () => {
    const t = await blockedCard();
    await t.say({ action: "retry_card", card: "APP-1", reason: "the tool is installed now" });
    expect(t.heart.listPendingActions()).toEqual([]);
    expect(t.status()).toBe("ready");
    expect(t.backend.comments.at(-1)?.body).toContain("the tool is installed now");
    const entry = t.heart.undoLog.list("app").find((e) => e.action === "retry_card");
    expect(entry?.summary).toBe("Retry APP-1 from its existing branch: the tool is installed now");
    await t.heart.undo(entry?.id ?? "");
    expect(t.status()).toBe("cancelled");
  });

  it("runs a retry asked by the head", async () => {
    const t = await blockedCard();
    await t.say({ action: "retry_card", card: "APP-1", reason: "the tool is installed now" });
    await t.rerun();
    expect(t.status()).toBe("done");
    expect(t.files()).toContain("src/first.ts");
  });

  describe("whose branch is on the remote with an open pull request (FIX-63)", () => {
    /** The card has pushed its branch and opened its pull request; the local branch is gone, so only the remote holds the work. */
    const pushedCard = async () => {
      const t = await blockedCard({ origin: true });
      expect(t.backend.prs).toEqual([expect.objectContaining({ branch: BRANCH, merged: false })]);
      git(t.code, "branch", "-D", BRANCH);
      const pushed = git(t.remote, "rev-parse", BRANCH).trim();
      return { ...t, pushed };
    };
    /** The remote branch kept the earlier work, gained the new run's, and the one pull request was merged. */
    const continuedOnRemote = (t: Awaited<ReturnType<typeof pushedCard>>) => {
      expect(t.status()).toBe("done");
      expect(git(t.remote, "merge-base", "--is-ancestor", t.pushed, BRANCH)).toBe("");
      const files = git(t.remote, "ls-tree", "-r", "--name-only", BRANCH);
      expect(files).toContain("src/first.ts");
      expect(files).toContain("src/second.ts");
      expect(t.backend.prs).toEqual([expect.objectContaining({ branch: BRANCH, merged: true })]);
    };
    /** After a restart the card keeps its status and the first tick resumes it (HEART-22). */
    const resume = async (t: Awaited<ReturnType<typeof pushedCard>>) => {
      await t.heart.tick();
      await t.heart.idle();
    };
    const backTo = async (t: Awaited<ReturnType<typeof pushedCard>>, status: "in_progress" | "review") => {
      const card = t.backend.cards.get("app/APP-1");
      if (!card) throw new Error("APP-1 is missing");
      await t.backend.setStatus(t.heart.projects.get("app"), card, status);
    };

    it("continues on the remote branch after boros restarts while the card runs", async () => {
      const t = await pushedCard();
      await backTo(t, "in_progress");
      t.db.run(
        "INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', 'APP-1', '[]', '2026-01-01')",
      );
      expect(await t.heart.recover()).toEqual(["app/APP-1"]);
      await resume(t);
      expect(t.brief()).toContain(`existing branch \`${BRANCH}\``);
      continuedOnRemote(t);
    });

    it("continues on the remote branch when recovery finds the card orphaned in review", async () => {
      const t = await pushedCard();
      await backTo(t, "review");
      expect(await t.heart.recover()).toEqual(["app/APP-1"]);
      await resume(t);
      continuedOnRemote(t);
    });

    it("continues on the remote branch when retried", async () => {
      const t = await pushedCard();
      await t.retry({ reason: "CI is fixed" });
      expect(t.backend.comments.at(-1)?.body).toContain(`continues on branch \`${BRANCH}\``);
      await t.rerun();
      continuedOnRemote(t);
    });

    it("continues on the remote branch, not the title's, when the card was renamed and restarted", async () => {
      const t = await pushedCard();
      rename(t);
      await backTo(t, "review");
      await t.heart.recover();
      await resume(t);
      continuedOnRemote(t);
    });

    it("starts over only when restarted from scratch, closing the old pull request with a comment", async () => {
      const t = await pushedCard();
      const closing: string[] = [];
      const close = t.backend.closePullRequests.bind(t.backend);
      // MemoryBackend.closePullRequests drops the comment: record it on the way.
      Object.assign(t.backend, {
        closePullRequests: async (...args: Parameters<CardsBackend["closePullRequests"]>) => {
          closing.push(args[2]);
          return close(args[0], args[1]);
        },
      });
      await t.say({ action: "retry_card", card: "APP-1", reason: "the approach was wrong", from: "scratch" });
      expect(t.status()).toBe("ready");
      expect(closing).toEqual([expect.stringContaining("restarts from scratch on branch")]);
      expect(t.backend.prs[0]).toMatchObject({ branch: BRANCH, closed: true });
      expect(t.backend.comments.at(-1)?.body).toContain("Closed its pull request(s) #1");
      const entry = t.heart.undoLog.list("app").find((e) => e.action === "retry_card");
      expect(entry?.summary).toBe(
        "Restart APP-1 from scratch, closing its pull request: the approach was wrong",
      );

      await t.rerun();
      expect(t.status()).toBe("done");
      expect(t.brief()).toContain("restarted from scratch");
      const fresh = `${BRANCH}-2`;
      expect(t.backend.prs[1]).toMatchObject({ branch: fresh, merged: true });
      const files = git(t.remote, "ls-tree", "-r", "--name-only", fresh);
      expect(files).not.toContain("src/first.ts");
      expect(files).toContain("src/second.ts");
      // The old branch is kept, untouched.
      expect(git(t.remote, "rev-parse", BRANCH).trim()).toBe(t.pushed);
    });
  });

  describe("whose saved pull request is no longer open (FIX-23)", () => {
    const savedNumber = (t: Awaited<ReturnType<typeof blockedCard>>) =>
      (JSON.parse(t.db.kvGet("pr:app/APP-1") ?? "{}") as { number?: number }).number;

    it("merges through the reopened pull request after its cancel is undone (HEART-40)", async () => {
      const t = await blockedCard({ origin: true });
      await t.say({ action: "cancel_card", card: "APP-1", reason: "not needed" });
      expect(t.backend.prs).toEqual([expect.objectContaining({ closed: true, merged: false })]);
      const cancel = t.heart.undoLog.list("app").find((e) => e.action === "cancel_card");
      await t.heart.undo(cancel?.id ?? "");
      await t.rerun();
      expect(t.status()).toBe("done");
      expect(t.backend.prs).toEqual([expect.objectContaining({ closed: false, merged: true })]);
    });

    it("reopens a pull request closed by hand and merges it", async () => {
      const t = await blockedCard({ origin: true });
      await t.backend.closePullRequests(
        t.heart.projects.get("app"),
        Card.parse(t.backend.cards.get("app/APP-1")),
      );
      await t.retry();
      await t.rerun();
      expect(t.status()).toBe("done");
      expect(t.backend.prs).toEqual([expect.objectContaining({ closed: false, merged: true })]);
    });

    it.each([
      { gone: "cannot be reopened", left: { closed: true, reopenRefused: true } },
      { gone: "was already merged", left: { merged: true } },
    ])("opens a new pull request when the saved one $gone, naming both on the issue", async ({ left }) => {
      const t = await blockedCard({ origin: true });
      Object.assign(t.backend.prs[0] ?? {}, left);
      await t.retry();
      await t.rerun();
      expect(t.status()).toBe("done");
      expect(t.backend.prs).toHaveLength(2);
      expect(t.backend.prs[1]).toMatchObject({ branch: BRANCH, merged: true });
      expect(savedNumber(t)).toBe(2);
      expect(t.backend.comments.map((c) => c.body)).toContainEqual(expect.stringMatching(/#1\b[\s\S]*#2\b/));
    });
  });

  const LESSONS = ".claude/rules/lessons.md";
  /**
   * APP-1's branch as an earlier boros left it: with the heart's own lessons commit on it, and the union attribute
   * that boros set in the repository when it made that commit.
   */
  const withHeartLessons = (t: Awaited<ReturnType<typeof blockedCard>>) => {
    const old = join(t.root, "old");
    git(t.root, "clone", "-q", "-b", BRANCH, t.remote, old);
    mkdirSync(join(old, ".claude/rules"), { recursive: true });
    writeFileSync(join(old, LESSONS), "# Lessons learned\n\n- remember Y (APP-1)\n");
    git(old, "add", "-A");
    git(old, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "docs(APP-1): lessons learned");
    git(old, "push", "-q", "origin", BRANCH);
    writeFileSync(join(t.code, ".git/info/attributes"), `${LESSONS} merge=union\n`);
  };
  /** Another card merges on the remote's main, adding its own lesson, while APP-1 is blocked. */
  const otherCardMerges = (t: Awaited<ReturnType<typeof blockedCard>>) => {
    const other = join(t.root, "other");
    git(t.root, "clone", "-q", t.remote, other);
    mkdirSync(join(other, ".claude/rules"), { recursive: true });
    writeFileSync(join(other, LESSONS), "# Lessons learned\n\n- remember Z (APP-2)\n");
    writeFileSync(join(other, "other.ts"), "other\n");
    git(other, "add", "-A");
    git(other, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "feat(APP-2): other card");
    git(other, "push", "-q", "origin", "main");
  };

  it("is not blocked by the heart's lessons commit when the fang merges main into the branch", async () => {
    const t = await blockedCard({
      origin: true,
      later: (wt) => {
        git(wt, "fetch", "-q", "origin");
        git(wt, "-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-edit", "origin/main");
      },
    });
    withHeartLessons(t);
    expect(git(t.remote, "show", `${BRANCH}:${LESSONS}`)).toContain("- remember Y (APP-1)");
    otherCardMerges(t);
    await t.retry();
    await t.rerun();
    expect(t.backend.comments.map((c) => c.body).join("\n")).not.toContain("outside the write scope");
    expect(t.status()).toBe("done");
  });

  it("is not blocked by the heart's lessons commit when the fang rebases the branch on main", async () => {
    const t = await blockedCard({
      origin: true,
      later: (wt) => {
        git(wt, "fetch", "-q", "origin");
        git(wt, "-c", "user.name=t", "-c", "user.email=t@t", "rebase", "-q", "origin/main");
      },
    });
    withHeartLessons(t);
    otherCardMerges(t);
    await t.retry();
    await t.rerun();
    expect(t.backend.comments.map((c) => c.body).join("\n")).not.toContain("outside the write scope");
    expect(t.status()).toBe("done");
  });

  it("still blocks a retried fang that changes the lessons file itself", async () => {
    const t = await blockedCard({
      origin: true,
      later: (wt) => writeFileSync(join(wt, LESSONS), "# Lessons learned\n\n- rewritten by the fang\n"),
    });
    withHeartLessons(t);
    await t.retry();
    await t.rerun();
    expect(t.status()).toBe("blocked");
    expect(t.backend.comments.at(-1)?.body).toContain(`Changed files outside the write scope: ${LESSONS}`);
  });

  it("still blocks a retried fang that removes a lesson the heart added", async () => {
    const t = await blockedCard({
      origin: true,
      later: (wt) =>
        writeFileSync(
          join(wt, LESSONS),
          readFileSync(join(wt, LESSONS), "utf8").replace("- remember Y (APP-1)\n", ""),
        ),
    });
    withHeartLessons(t);
    await t.retry();
    await t.rerun();
    expect(t.status()).toBe("blocked");
    expect(t.backend.comments.at(-1)?.body).toContain(`Changed files outside the write scope: ${LESSONS}`);
  });

  it("still blocks a retried fang that adds its own line to the lessons file", async () => {
    const t = await blockedCard({
      origin: true,
      later: (wt) =>
        writeFileSync(join(wt, LESSONS), `${readFileSync(join(wt, LESSONS), "utf8")}- mine (APP-1)\n`),
    });
    withHeartLessons(t);
    await t.retry();
    await t.rerun();
    expect(t.status()).toBe("blocked");
    expect(t.backend.comments.at(-1)?.body).toContain(`Changed files outside the write scope: ${LESSONS}`);
  });
});

describe("blocked-card recovery (ADR 0040)", () => {
  /** A heart with a clock the test moves, and APP-1 ready. */
  async function recovering(
    script: FakeScript,
    card: Partial<Card> = {},
    options: { origin?: boolean; lockfileExec?: LockfileExec } = {},
  ) {
    let clock = new Date("2026-12-08T10:00:00.000Z");
    const env = setup(script, undefined, {
      now: () => clock,
      ...(options.lockfileExec ? { lockfileExec: options.lockfileExec } : {}),
    });
    const remote = join(env.root, "origin.git");
    if (options.origin) {
      git(env.root, "init", "-q", "--bare", "-b", "main", remote);
      git(env.code, "remote", "add", "origin", remote);
      git(env.code, "push", "-q", "origin", "main");
    }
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
    const bite = async () => {
      await env.heart.command("app", "bite", "APP-1");
      await env.heart.idle();
    };
    const later = async (ms: number) => {
      clock = new Date(clock.getTime() + ms);
      await env.heart.tick();
    };
    const status = () => env.backend.cards.get("app/APP-1")?.status;
    const comments = () => env.backend.comments.filter((c) => c.card === "APP-1").map((c) => c.body);
    const stops = () => comments().filter((b) => b.startsWith("### boros stopped this card"));
    const fangs = () => env.fake.sessions.filter((o) => o.level === "executor");
    const failure = async () =>
      (await env.heart.digestOf("app")).items.find((i) => i.kind === "failure" && i.ref === "APP-1");
    return { ...env, project, remote, bite, later, status, comments, stops, fangs, failure };
  }

  const blockedFang = (summary: string): FakeScript => ({
    respond: (opts) => (opts.level === "investigator" ? approve : report("blocked", { summary })),
    writes: { "src/first.ts": "first\n" },
  });

  it("names the cause in the stop comment and retries once its due time came, on its branch with the cause in the brief", async () => {
    const t = await recovering(blockedFang("the build tool is missing"));
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("**Cause:** `fang_blocked`");
    expect(t.stops().at(-1)).toContain("attempt 1 of 1");
    expect(t.heart.recovery.get("app", "APP-1")?.dueAt).toBe("2026-12-08T10:00:10.000Z");

    await t.later(9_000);
    expect(t.status()).toBe("blocked");
    await t.later(1_000);
    expect(t.status()).toBe("ready");
    expect(t.heart.recovery.get("app", "APP-1")?.dueAt).toBeNull();
    expect(t.comments().at(-1)).toContain("### boros retries this card");
    expect(t.comments().at(-1)).toContain("(`fang_blocked`) the build tool is missing");

    await t.bite();
    const brief = t.fangs().at(-1)?.instructions ?? "";
    expect(brief).toContain("Your worktree is on the card's existing branch");
    expect(brief).toContain("**Cause:** `fang_blocked`");
    expect(brief).toContain("**Why it was blocked:** the build tool is missing");
  });

  it("starts an automatic retry and the user's retry by self-consumption, without an eat or a bite (boros#1203)", async () => {
    const t = await recovering(blockedFang("the build tool is missing"));
    await t.bite();
    expect(t.status()).toBe("blocked");
    t.settings.update({ selfConsumption: { mode: "on", eligibleRisks: ["low"] } });
    // The automatic retry moves the card to Ready; the next tick starts it by itself.
    await t.later(10_000);
    expect(t.status()).not.toBe("blocked");
    await t.heart.idle();
    await t.later(0);
    await t.heart.idle();
    expect(t.fangs()).toHaveLength(2);
    expect(t.status()).toBe("blocked");
    // Its retries used, the user retries it: the tick starts it again by itself.
    await t.heart.retryCard("app", "APP-1", "the tool is installed now");
    await t.later(0);
    await t.heart.idle();
    expect(t.fangs()).toHaveLength(3);
    expect(t.heart.economy.eatState("app").state).toBe("idle");
  });

  it("stores repeated agent failures as a crash, not as the fang reporting blocked", async () => {
    // Every turn repeats one tool call past quality.loopDetection (3), so the session stops it as a failed turn.
    const t = await recovering({
      respond: () => "still working",
      tools: () => Array.from({ length: 3 }, () => ({ name: "Bash", summary: "npm test" })),
    });
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("The agent failed 2 times");
    expect(t.stops().at(-1)).toContain("**Cause:** `crash`");
    expect(t.heart.recovery.get("app", "APP-1")?.cause).toBe("crash");
  });

  it("sends a card that used its retries to the digest with the cause, the attempts and the last stop reason", async () => {
    const t = await recovering(blockedFang("the build tool is missing"));
    await t.bite();
    await t.later(10_000);
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("No automatic retry");
    await triaged(t.heart, true);
    await t.later(3_600_000);
    expect(t.status()).toBe("blocked");
    const item = await t.failure();
    expect(item?.detail).toContain("cause fang_blocked, 1 automatic retry");
    expect(item?.detail).toContain("Last stop: the build tool is missing");
  });

  it("leaves a card waiting for its automatic retry out of the digest", async () => {
    const t = await recovering(blockedFang("the build tool is missing"));
    await t.bite();
    expect(await t.failure()).toBeUndefined();
  });

  it("drops the pending retry when the user retries the card, counting its causes from zero", async () => {
    const t = await recovering(blockedFang("the build tool is missing"));
    await t.bite();
    await t.heart.retryCard("app", "APP-1", "the tool is installed now");
    expect(t.heart.recovery.get("app", "APP-1")).toBeNull();
    await t.bite();
    expect(t.stops().at(-1)).toContain("attempt 1 of 1");
  });

  it("never retries a cancelled card automatically", async () => {
    const t = await recovering(blockedFang("the build tool is missing"));
    await t.bite();
    const card = t.backend.cards.get("app/APP-1") as Card;
    await t.backend.setStatus(t.project, card, "cancelled");
    await t.later(10_000);
    expect(t.status()).toBe("cancelled");
    expect(t.heart.recovery.get("app", "APP-1")).toBeNull();
  });

  it("keeps a card cancelled while its automatic retry is being prepared", async () => {
    const t = await recovering(blockedFang("the build tool is missing"));
    await t.bite();
    const prepare = t.heart.runner.prepareRetry.bind(t.heart.runner);
    t.heart.runner.prepareRetry = async (...args: Parameters<typeof prepare>) => {
      const retry = await prepare(...args);
      // The user cancels the card while preparing is still slow.
      const [project, card] = args;
      const current = t.backend.cards.get(`${project.slug}/${card.id}`) as Card;
      await t.heart.setCardStatus(project, current, "cancelled");
      return retry;
    };

    await t.later(10_000);

    expect(t.status()).toBe("cancelled");
  });

  it("prepares a due retry once when two ticks find it due together", async () => {
    const t = await recovering(blockedFang("the build tool is missing"));
    await t.bite();
    t.db.run(
      "UPDATE card_recovery SET due_at = ? WHERE project = 'app' AND card_id = 'APP-1'",
      "2020-01-01T00:00:00.000Z",
    );
    const prepare = t.heart.runner.prepareRetry.bind(t.heart.runner);
    let prepared = 0;
    t.heart.runner.prepareRetry = async (...args: Parameters<typeof prepare>) => {
      prepared++;
      return prepare(...args);
    };

    const projects = t.heart.projects.list();
    await Promise.all([t.heart.startDueRetries(projects), t.heart.startDueRetries(projects)]);

    expect(prepared).toBe(1);
  });

  it("keeps a project eating while a retry is pending, and runs the retry once it is due (FIX-207)", async () => {
    const t = await recovering(blockedFang("the build tool is missing"));
    await t.heart.command("app", "eat");
    await t.heart.idle();
    await t.heart.tick();
    expect(t.status()).toBe("blocked");
    expect(t.heart.economy.eatState("app").state).toBe("eating");
    const before = t.fangs().length;

    await t.later(10_000);
    await t.heart.idle();

    expect(t.fangs().length).toBe(before + 1);
  });

  it("does not retry a card blocked before causes were stored", async () => {
    const t = await recovering({ respond: () => "ok" }, { status: "blocked" });
    t.backend.cards.set("app/APP-1", { ...(t.backend.cards.get("app/APP-1") as Card), status: "blocked" });
    await t.later(3_600_000);
    expect(t.status()).toBe("blocked");
    expect(t.heart.recovery.get("app", "APP-1")).toBeNull();
  });

  it("retries a crashed run with backoff and forgets its recovery once the card is done", async () => {
    const t = await recovering({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/a.ts": "a\n" },
    });
    const checks = t.backend.checks.bind(t.backend);
    t.backend.checks = async () => {
      throw new Error("ENOSPC: no space left on device");
    };
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("**Cause:** `crash`");
    expect(t.stops().at(-1)).toContain("attempt 1 of 3");

    t.backend.checks = checks;
    await t.later(10_000);
    expect(t.status()).toBe("ready");
    await t.bite();
    expect(t.status()).toBe("done");
    expect(t.heart.recovery.get("app", "APP-1")).toBeNull();
  });

  it("marks a card done instead of running it again when its pull request merged before the crash", async () => {
    const t = await recovering({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/a.ts": "a\n" },
    });
    const merge = t.backend.merge.bind(t.backend);
    // GitHub merges, yet answers with an error (FIX-59).
    Object.assign(t.backend, {
      merge: async (...args: Parameters<CardsBackend["merge"]>) => {
        await merge(args[0], args[1], args[2]);
        throw new Error("Merge already in progress");
      },
    });
    await t.bite();
    expect(t.status()).toBe("blocked");

    await t.later(10_000);
    await t.bite();
    expect(t.status()).toBe("done");
    expect(t.fangs()).toHaveLength(1);
    expect(t.backend.prs).toHaveLength(1);
    expect(t.comments().at(-1)).toContain("Pull request #1 is already merged");
    expect(t.heart.recovery.get("app", "APP-1")).toBeNull();
    expect(t.heart.leases()).toEqual([]);
  });

  it("widens the scope with files changed outside it when the heart may grant them, and retries", async () => {
    const t = await recovering(
      {
        respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
        writes: { "src/other/x.ts": "x\n" },
      },
      { writeScope: ["src/auth/**"] },
    );
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("**Cause:** `out_of_scope`");
    expect(t.comments().some((b) => b.includes("Write scope widened") && b.includes("src/other/x.ts"))).toBe(
      true,
    );
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toContain("src/other/x.ts");

    await t.later(10_000);
    await t.bite();
    expect(t.status()).toBe("done");
  });

  it("sends a card that changed a protected file to the digest without widening its scope", async () => {
    const t = await recovering({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { ".github/workflows/ci.yml": "on: push\n" },
    });
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("No automatic retry");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**"]);
    await t.later(3_600_000);
    expect(t.status()).toBe("blocked");
    expect((await t.failure())?.detail).toContain("cause out_of_scope");
  });

  it("retries a failed CI once on a fresh rebase, then sends it to the digest", async () => {
    const t = await recovering({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/a.ts": "a\n" },
    });
    t.backend.checks = async () => "failure";
    await t.bite();
    expect(t.stops().at(-1)).toContain("**Cause:** `ci_failed`");
    await t.later(10_000);
    await t.bite();
    expect(t.fangs().at(-1)?.instructions).toContain("# Conflict protocol");
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("No automatic retry");
    expect(t.heart.recovery.get("app", "APP-1")?.attempts).toEqual({ ci_failed: 1 });
  });

  const failingCi = async () => {
    const t = await recovering({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/a.ts": "a\n" },
    });
    t.backend.checks = async () => "failure";
    return t;
  };
  const secret = `ghp_${"a".repeat(36)}`;
  const failedJob = {
    job: "check",
    steps: [{ name: "Run pnpm check", startedAt: null, completedAt: null }],
    log: [
      "2026-12-08T10:00:00.0000000Z \u001b[31mAssertionError: expected 1 to be 2\u001b[0m",
      `2026-12-08T10:00:01.0000000Z using ${secret}`,
      "2026-12-08T10:00:02.0000000Z ##[error]Process completed with exit code 1.",
    ].join("\n"),
  };

  it("names the failing job and step and carries its masked log to the issue and the retry brief", async () => {
    const t = await failingCi();
    t.backend.failedJobLogs = [failedJob];
    await t.bite();
    const stop = t.stops().at(-1) ?? "";
    expect(stop).toContain("CI failed on the pull request. Failing: `check` at step `Run pnpm check`.");
    expect(stop).toContain("<details>");
    expect(stop).toContain("AssertionError: expected 1 to be 2");
    expect(stop).toContain("[REDACTED GITHUB TOKEN]");
    expect(stop).not.toContain(secret);
    expect(stop).not.toContain("\u001b");
    expect(t.heart.recovery.get("app", "APP-1")?.reason).toContain("`Run pnpm check`");

    await t.later(10_000);
    await t.bite();
    const brief = t.fangs().at(-1)?.instructions ?? "";
    expect(brief).toContain("### Failing CI log");
    expect(brief).toContain("AssertionError: expected 1 to be 2");
    expect(brief).not.toContain(secret);
  });

  it("states on the issue and in the brief why the log could not be fetched", async () => {
    const t = await failingCi();
    t.backend.failedJobLogs = new Error("HTTP 410: logs expired");
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("could not be fetched: HTTP 410: logs expired");
    await t.later(10_000);
    await t.bite();
    expect(t.fangs().at(-1)?.instructions).toContain("could not be fetched: HTTP 410: logs expired");
  });

  it("drops the failing log once CI passes", async () => {
    const t = await failingCi();
    t.backend.failedJobLogs = [failedJob];
    await t.bite();
    expect(t.db.kvGet("ci-log:app/APP-1")).toContain("AssertionError");
    t.backend.checks = async () => "success";
    await t.later(10_000);
    await t.bite();
    expect(t.status()).toBe("done");
    expect(t.db.kvGet("ci-log:app/APP-1")).toBe("");
  });

  it("keeps a ci_failed retry's rebase and fixes when that retry stops before pushing", async () => {
    let code = "";
    let runs = 0;
    const seen = { fix: false, other: false };
    const t = await recovering(
      {
        respond: (opts, text) => {
          if (opts.level === "investigator") return approve;
          if (!text.startsWith("Implement this card now")) return report("done");
          runs++;
          if (runs === 3) {
            seen.fix = existsSync(join(opts.cwd, "src/fix.ts"));
            seen.other = existsSync(join(opts.cwd, "src/other.ts"));
          }
          if (runs === 2) {
            writeFileSync(join(opts.cwd, "src/fix.ts"), "fix\n");
            return report("blocked", { summary: "the fix needs a decision" });
          }
          return report("done");
        },
        writes: { "src/a.ts": "a\n" },
      },
      {},
      { origin: true },
    );
    code = t.code;
    const checks = t.backend.checks.bind(t.backend);
    // CI fails, and another card merges into main meanwhile, without conflicting.
    t.backend.checks = async () => {
      writeFileSync(join(code, "src/other.ts"), "other\n");
      git(code, "add", "-A");
      git(code, "commit", "-qm", "feat(APP-9): other");
      git(code, "push", "-q", "origin", "main");
      t.backend.checks = async () => "failure";
      return "failure";
    };
    await t.bite();
    expect(t.stops().at(-1)).toContain("**Cause:** `ci_failed`");

    t.backend.checks = checks;
    await t.later(10_000);
    await t.bite();
    expect(t.stops().at(-1)).toContain("**Cause:** `fang_blocked`");

    await t.later(10_000);
    await t.bite();
    expect(seen).toEqual({ fix: true, other: true });
    expect(t.status()).toBe("done");
    const branch = t.backend.prs[0]?.branch ?? "";
    expect(git(t.remote, "show", `${branch}:src/fix.ts`)).toBe("fix\n");
  });

  it("retries a cancelled CI on the unchanged work with a new commit, without implementing the card again", async () => {
    const prompts: string[] = [];
    const t = await recovering(
      {
        respond: (opts, text) => {
          if (opts.level === "investigator") return approve;
          prompts.push(text);
          return report("done");
        },
        writes: { "src/a.ts": "a\n" },
      },
      {},
      { origin: true },
    );
    const checks = t.backend.checks.bind(t.backend);
    t.backend.checks = async () => "cancelled";
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("**Cause:** `ci_cancelled`");
    expect(t.stops().at(-1)).toContain("attempt 1 of 3");
    const branch = t.backend.prs[0]?.branch ?? "";
    const before = git(t.remote, "rev-parse", branch);

    t.backend.checks = checks;
    await t.later(10_000);
    await t.bite();
    expect(t.status()).toBe("done");
    expect(prompts.filter((p) => p.startsWith("Implement this card now"))).toHaveLength(1);
    expect(git(t.remote, "log", "-1", "--format=%s", branch).trim()).toBe("chore(APP-1): retry");
    expect(git(t.remote, "rev-parse", `${branch}^`)).toBe(before);
    expect(t.backend.prs[0]?.merged).toBe(true);
  });

  it("does not retry a card whose review kept requesting changes", async () => {
    const t = await recovering({
      respond: (opts) =>
        opts.level === "investigator"
          ? '```boros-verdict\n{"verdict":"request_changes","findings":["still wrong"]}\n```'
          : report("done"),
      writes: { "src/a.ts": "a\n" },
    });
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("**Cause:** `review_exhausted`");
    // ADR 0040 plans no retry for it; the one that follows is triage's (#1278), with the open findings quoted.
    expect(t.stops().at(-1)).toContain("No automatic retry");
    const row = await triaged(t.heart);
    const record = t.heart.recovery.get("app", "APP-1");
    if (row?.action === "retry") expect(record?.reason).toContain("boros triage (#1278)");
    else expect(record?.dueAt).toBeNull();
  });

  it("has the live fang resolve a conflict found at merge, and merges once CI is green on the resolution (FIX-238)", async () => {
    let reviews = 0;
    let code = "";
    const prompts: string[] = [];
    const t = await recovering(
      {
        respond: (opts, text) => {
          if (opts.level === "investigator") {
            // Another card merges into main while this one is in review.
            if (++reviews === 1) {
              writeFileSync(join(code, "src/a.ts"), "main\n");
              git(code, "add", "-A");
              git(code, "commit", "-qm", "feat(APP-9): other");
              git(code, "push", "-q", "origin", "main");
            }
            return approve;
          }
          prompts.push(text);
          if (text.includes("The rebase stopped with conflicts in"))
            writeFileSync(join(opts.cwd, "src/a.ts"), "main\ncard\n");
          return report("done");
        },
        writes: { "src/a.ts": "card\n" },
      },
      {},
      { origin: true },
    );
    code = t.code;
    await t.bite();
    expect(t.status()).toBe("done");
    expect(t.stops()).toHaveLength(0);
    expect(t.fangs()).toHaveLength(1);
    // The fang's first-run instructions do not hold the protocol: it comes with the conflicts.
    expect(prompts.at(-1)).toContain("# Conflict protocol");
    expect(prompts.at(-1)).toContain("- src/a.ts");
    // The card was implemented once: the conflict turn only resolved the rebase.
    expect(prompts.filter((p) => p.startsWith("Implement this card now"))).toHaveLength(1);
    const branch = t.backend.prs[0]?.branch ?? "";
    expect(git(t.remote, "show", `${branch}:src/a.ts`)).toBe("main\ncard\n");
    expect(t.backend.prs[0]?.merged).toBe(true);
  });

  describe("a conflicted lockfile in the conflict remedy (FIX-87)", () => {
    /** The package manager: main's lockfile plus what the card adds. Counts its runs. */
    const packageManager = (ok = true) => {
      const runs: Array<{ cmd: string; args: string[] }> = [];
      const exec: LockfileExec = async (cmd, args, cwd) => {
        runs.push({ cmd, args });
        if (!ok) return { ok: false, out: "ERR_PNPM_FETCH_404 registry unreachable" };
        const lock = readFileSync(join(cwd, "pnpm-lock.yaml"), "utf8");
        writeFileSync(join(cwd, "pnpm-lock.yaml"), `${lock}card: 1\n`);
        return { ok: true, out: "" };
      };
      return { exec, runs };
    };

    /**
     * APP-1 adds a lockfile entry (and src/a.ts); during its review another card changes main the same way, so the
     * merge lock finds the conflict and the run resolves it (FIX-238).
     */
    async function conflicted(
      exec: LockfileExec,
      mainFiles: Record<string, string>,
      fang: (text: string, cwd: string) => void = () => {},
    ) {
      let reviews = 0;
      let code = "";
      const prompts: string[] = [];
      const t = await recovering(
        {
          respond: (opts, text) => {
            if (opts.level === "investigator") {
              if (++reviews === 1) {
                for (const [f, content] of Object.entries(mainFiles)) writeFileSync(join(code, f), content);
                git(code, "add", "-A");
                git(code, "commit", "-qm", "feat(APP-9): other");
                git(code, "push", "-q", "origin", "main");
              }
              return approve;
            }
            prompts.push(text);
            // Only the first run adds the dependency: later turns leave the lockfile to the remedy.
            if (text.startsWith("Implement this card now"))
              writeFileSync(join(opts.cwd, "pnpm-lock.yaml"), "base: 1\ncard-only: 1\n");
            fang(text, opts.cwd);
            return report("done");
          },
          writes: { "src/a.ts": "card\n" },
        },
        { writeScope: ["src/**", "pnpm-lock.yaml"] },
        { origin: true, lockfileExec: exec },
      );
      code = t.code;
      await t.bite();
      expect(t.stops()).toHaveLength(0);
      return { t, prompts };
    }

    it("regenerates the lockfile with the package manager and merges without asking the fang", async () => {
      const pm = packageManager();
      const { t, prompts } = await conflicted(pm.exec, { "pnpm-lock.yaml": "base: 1\nmain: 1\n" });
      expect(t.status()).toBe("done");
      expect(pm.runs).toEqual([{ cmd: "pnpm", args: ["install", "--lockfile-only", "--ignore-scripts"] }]);
      expect(prompts.some((p) => p.includes("The rebase stopped with conflicts in"))).toBe(false);
      const branch = t.backend.prs[0]?.branch ?? "";
      expect(git(t.remote, "show", `${branch}:pnpm-lock.yaml`)).toBe("base: 1\nmain: 1\ncard: 1\n");
      expect(t.backend.prs[0]?.merged).toBe(true);
    });

    it("sends the fang only the conflicts left, saying which lockfile it regenerated", async () => {
      const pm = packageManager();
      const { t, prompts } = await conflicted(
        pm.exec,
        { "pnpm-lock.yaml": "base: 1\nmain: 1\n", "src/a.ts": "main\n" },
        (text, cwd) => {
          if (text.includes("The rebase stopped with conflicts in"))
            writeFileSync(join(cwd, "src/a.ts"), "main\ncard\n");
        },
      );
      expect(t.status()).toBe("done");
      const prompt = prompts.find((p) => p.includes("The rebase stopped with conflicts in")) ?? "";
      expect(prompt).toContain("- src/a.ts");
      expect(prompt).not.toContain("- pnpm-lock.yaml");
      expect(prompt).toContain("boros already regenerated pnpm-lock.yaml with the package manager");
      const branch = t.backend.prs[0]?.branch ?? "";
      expect(git(t.remote, "show", `${branch}:pnpm-lock.yaml`)).toBe("base: 1\nmain: 1\ncard: 1\n");
    });

    it("hands the lockfile to the fang with the error when the package manager fails", async () => {
      const pm = packageManager(false);
      const { t, prompts } = await conflicted(
        pm.exec,
        { "pnpm-lock.yaml": "base: 1\nmain: 1\n" },
        (text, cwd) => {
          if (text.includes("The rebase stopped with conflicts in"))
            writeFileSync(join(cwd, "pnpm-lock.yaml"), "base: 1\nmain: 1\ncard-only: 1\n");
        },
      );
      expect(t.status()).toBe("done");
      const prompt = prompts.find((p) => p.includes("The rebase stopped with conflicts in")) ?? "";
      expect(prompt).toContain("- pnpm-lock.yaml");
      expect(prompt).toContain("Regenerating these lockfiles failed; run the package manager yourself:");
      expect(prompt).toContain("ERR_PNPM_FETCH_404 registry unreachable");
    });
  });

  it("records a merge that needed conflict rework, and notes in the digest when it lowers the shared-file limit", async () => {
    let reviews = 0;
    let code = "";
    const t = await recovering(
      {
        respond: (opts, text) => {
          if (opts.level === "investigator") {
            if (++reviews === 1) {
              writeFileSync(join(code, "src/a.ts"), "main\n");
              git(code, "add", "-A");
              git(code, "commit", "-qm", "feat(APP-9): other");
              git(code, "push", "-q", "origin", "main");
            }
            return approve;
          }
          if (text.includes("The rebase stopped with conflicts in"))
            writeFileSync(join(opts.cwd, "src/a.ts"), "main\ncard\n");
          return report("done");
        },
        writes: { "src/a.ts": "card\n" },
      },
      {},
      { origin: true },
    );
    code = t.code;
    // Four earlier merges, one with conflict rework: the fifth, conflicted, takes the share to 40% (over 30%).
    for (const [i, conflict] of [false, true, false, false].entries())
      t.heart.conflictFeedback.recordMerge("app", `APP-${20 + i}`, conflict, 2, 0.3);
    await t.bite();
    expect(t.status()).toBe("done");
    expect(t.heart.conflictFeedback.share("app")).toEqual({ conflicted: 2, merges: 5 });
    expect(t.heart.conflictFeedback.limit("app", 2)).toBe(1);
    const note = (await t.heart.digest.view("app")).items.find((i) => i.kind === "note");
    expect(note?.title).toBe("Shared-file limit lowered to 1");
    expect(note?.detail).toContain("conflict rework in 2 of the last 5 merges (40%)");
  });

  it("counts a resolution that fails CI as an attempt of the conflict", async () => {
    let reviews = 0;
    let conflictTurns = 0;
    let code = "";
    const t = await recovering(
      {
        respond: (opts, text) => {
          if (opts.level === "investigator") {
            if (++reviews === 1) {
              writeFileSync(join(code, "src/a.ts"), "main\n");
              git(code, "add", "-A");
              git(code, "commit", "-qm", "feat(APP-9): other");
              git(code, "push", "-q", "origin", "main");
            }
            return approve;
          }
          if (text.includes("The rebase stopped with conflicts in")) {
            // The first run cannot resolve the conflict found at merge: the card stops for it (attempt 1).
            if (++conflictTurns === 1) return report("blocked", { summary: "needs the other card's intent" });
            writeFileSync(join(opts.cwd, "src/a.ts"), "main\ncard\n");
          }
          return report("done");
        },
        writes: { "src/a.ts": "card\n" },
      },
      {},
      { origin: true },
    );
    code = t.code;
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("**Cause:** `conflict`");
    t.backend.checks = async () => "failure";
    await t.later(10_000);
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.stops().at(-1)).toContain("**Cause:** `conflict`");
    expect(t.stops().at(-1)).toContain("attempt 2 of 3");
    expect(t.backend.prs[0]?.merged).toBe(false);
  });
});
