/** The kill switch and the circuit breakers, through the heart (HEART-36). */
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  approve,
  chatSays,
  git,
  newCard,
  replaceHeart,
  report,
  setup,
  stopHeart,
  until,
} from "../../test/heart-setup";
import { Heart } from "../heart";
import type { StartOptions } from "../runtimes/types";

let engaged: Heart | null = null;
afterEach(() => {
  // The global kill switch gates the whole process's remote writes: never leave it engaged for the next test.
  engaged?.safety.release(null);
  engaged = null;
  stopHeart();
});

const BRANCH = "feat/APP-1-card-app-1";

/** A heart whose head runs `action` when told to, whose fang runs `fang` on each turn and hangs while `hold` says so. */
function safetySetup(
  opts: { fang?: (o: StartOptions) => string; hold?: (o: StartOptions) => boolean; now?: () => Date } = {},
) {
  let headAction: unknown = null;
  const t = setup(
    {
      respond: (o) => {
        if (o.level === "planner")
          return headAction ? `\`\`\`boros-action\n${JSON.stringify(headAction)}\n\`\`\`` : "ok";
        if (o.level === "investigator") return approve;
        return opts.fang ? opts.fang(o) : report("done", { lessons: [] });
      },
      hang: (o) => o.level === "executor" && (opts.hold?.(o) ?? false),
      // Each card writes in its own folder (its worktree is named after it).
      writes: (o) => ({ [`src/${basename(o.cwd)}/a.ts`]: "a\n" }),
    },
    undefined,
    opts.now ? { now: opts.now } : {},
  );
  // A remote, as a real project has: a card's next run continues on the branch its last run pushed.
  const remote = join(t.root, "origin.git");
  git(t.root, "init", "-q", "--bare", "-b", "main", remote);
  git(t.code, "remote", "add", "origin", remote);
  git(t.code, "push", "-q", "origin", "main");
  const head = t.heart.head("app");
  const say = async (action: unknown) => {
    headAction = action;
    await t.heart.chat(head.id, "do it");
    headAction = null;
  };
  const status = (id: string) => t.backend.cards.get(`app/${id}`)?.status;
  const notes = () =>
    t.db
      .all<{ title: string }>(
        "SELECT title FROM digest_items WHERE project = 'app' AND kind = 'note' ORDER BY rowid",
      )
      .map((r) => r.title);
  return { ...t, head, say, status, notes };
}

describe("a project's kill switch", () => {
  it("aborts its running cards back to Ready with their branch and worktree, starts none, then resumes them on release", async () => {
    let hold = true;
    const seen: Array<{ branch: string; log: string }> = [];
    const t = safetySetup({
      hold: () => hold,
      fang: (o) => {
        seen.push({
          branch: git(o.cwd, "rev-parse", "--abbrev-ref", "HEAD").trim(),
          log: git(o.cwd, "log", "--format=%s"),
        });
        return report("done", { lessons: [] });
      },
    });
    await t.say({ action: "create_cards", cards: [newCard("APP-1")] });
    await t.heart.command("app", "eat");
    const worktree = join(t.paths.worktrees, "app", "APP-1");
    // The fang's turn wrote its file and hangs.
    await until(
      () => existsSync(join(worktree, "src/APP-1/a.ts")) && t.heart.runner.fangOf("app", "APP-1") !== null,
    );
    await new Promise((r) => setTimeout(r, 50));
    hold = false;

    expect(t.heart.safety.engage("app", "a bad deploy")).toMatch(/stopped app\/APP-1/);
    await t.heart.idle();
    expect(t.status("APP-1")).toBe("ready");
    expect(t.fake.interrupts.length).toBeGreaterThan(0);
    expect(existsSync(worktree)).toBe(true);
    expect(git(t.code, "show", `${BRANCH}:src/APP-1/a.ts`)).toBe("a\n");

    // No card of the project starts: not by the tick, not by a bite.
    await t.heart.tick();
    expect(t.heart.runningCards()).toEqual([]);
    expect(await t.heart.command("app", "bite", "APP-1")).toMatch(
      /cannot start: kill switch engaged for app/,
    );
    expect(t.status("APP-1")).toBe("ready");

    t.heart.safety.release("app");
    await t.heart.tick();
    await until(() => t.status("APP-1") === "done");
    // The second run continued on the branch the first one left, with its work.
    expect(seen.at(-1)?.branch).toBe(BRANCH);
    expect(seen.at(-1)?.log).toContain("wip(APP-1)");
    expect(t.notes()).toEqual(["Kill switch engaged for app", "Kill switch released for app"]);
  });

  it("refuses the head's card actions with the reason in the head chat", async () => {
    const t = safetySetup();
    await t.say({ action: "create_cards", cards: [newCard("APP-1")] });
    t.heart.safety.engage("app", "a bad deploy");
    await t.say({ action: "create_cards", cards: [newCard("APP-2")] });
    await t.say({ action: "update_card", card: "APP-1", reason: "rename", changes: { title: "Renamed" } });
    await t.say({ action: "retry_card", card: "APP-1", reason: "again" });
    expect(chatSays(t.heart, t.head.id, "create_cards (APP-2) refused: kill switch engaged for app")).toBe(
      true,
    );
    expect(chatSays(t.heart, t.head.id, "refused: kill switch engaged for app")).toBe(true);
    expect(t.backend.cards.has("app/APP-2")).toBe(false);
    expect(t.backend.cards.get("app/APP-1")?.title).toBe("Card APP-1");
  });

  it("survives a restart of the heart", async () => {
    const t = safetySetup();
    await t.say({ action: "create_cards", cards: [newCard("APP-1")] });
    t.heart.safety.engage("app", "a bad deploy");
    stopHeart();
    const restarted = new Heart({ ...t.heart.d });
    replaceHeart(restarted);
    expect(restarted.safety.killReason("app")).toMatch(/kill switch engaged for app.*a bad deploy/);
    expect(await restarted.command("app", "bite", "APP-1")).toMatch(/cannot start: kill switch engaged/);
  });
});

describe("the global kill switch", () => {
  it("refuses the heart's GitHub writes and every project's head actions", async () => {
    const t = safetySetup();
    await t.say({ action: "create_cards", cards: [newCard("APP-1")] });
    engaged = t.heart;
    t.heart.safety.engage(null, "stop everything");
    const project = t.heart.projects.get("app");
    const card = t.backend.cards.get("app/APP-1");
    if (!card) throw new Error("no card");
    await expect(t.heart.backend.comment(project, card, "hi")).rejects.toThrow(
      /^kill switch engaged: comment refused/,
    );
    expect(t.backend.comments.filter((c) => c.body === "hi")).toEqual([]);
    await t.say({ action: "create_cards", cards: [newCard("APP-2")] });
    expect(chatSays(t.heart, t.head.id, "refused: kill switch engaged (global")).toBe(true);
    t.heart.safety.release(null);
    engaged = null;
    await t.heart.backend.comment(project, card, "hi");
    expect(t.backend.comments.filter((c) => c.body === "hi")).toHaveLength(1);
  });
});

describe("a project's circuit breaker", () => {
  it("opens on code failures on 3 cards: running cards merge, no new card starts, then one half-open card closes it", async () => {
    let clock = Date.now();
    let reds = 0;
    const t = safetySetup({
      now: () => new Date(clock),
      fang: (o) => {
        // While APP-1 runs, three other cards' CI comes back red with a code failure (FIX-248).
        if (o.cwd.endsWith("APP-1") && reds === 0)
          for (const id of ["X-1", "X-2", "X-3"]) {
            reds++;
            t.heart.safety.verdict(
              "app",
              { id, repo: "app" },
              { kind: "code", failing: [`src/${id}.test.ts > works`], signature: id, startedAt: null },
            );
          }
        return report("done", { lessons: [] });
      },
    });
    await t.say({
      action: "create_cards",
      cards: ["APP-1", "APP-2", "APP-3"].map((id) => newCard(id, { writeScope: [`src/${id}/**`] })),
    });
    expect(await t.heart.command("app", "bite", "APP-1")).toMatch(/^Next: APP-1/);
    await until(() => t.status("APP-1") === "done");
    expect(t.heart.safety.breakers.view("app").state).toBe("open");
    const opened = t.heart.notifier.list().find((n) => n.event === "breaker.opened");
    expect(opened?.body).toContain("code failures on 3 cards");
    expect(t.settings.get().notifications.events["breaker.opened"]).toBe("active");

    expect(await t.heart.command("app", "bite", "APP-2")).toMatch(/cannot start: circuit breaker/);
    clock += 30 * 60_000;
    expect(await t.heart.command("app", "bite", "APP-2")).toMatch(/^Next: APP-2/);
    expect(await t.heart.command("app", "bite", "APP-3")).toMatch(
      /cannot start: circuit breaker.*APP-2 is its one try/,
    );
    await until(() => t.status("APP-2") === "done");
    expect(t.heart.safety.breakers.view("app").state).toBe("closed");
    expect(t.notes()).toEqual([
      "Circuit breaker opened",
      "Circuit breaker half-open",
      // The half-open breaker's warning incident is not pushed: its notification is a digest note (HEART-183).
      "Incident (warning): app's circuit breaker is half-open: code failures on 3 cards within 60 minutes (X-1, X-2, X-3)",
      "Circuit breaker closed",
    ]);
  });

  it("does not open on cards blocked by exhausted review rounds (FIX-248)", async () => {
    const t = safetySetup();
    await t.say({ action: "create_cards", cards: [newCard("APP-1"), newCard("APP-2"), newCard("APP-3")] });
    const project = t.heart.projects.get("app");
    for (const id of ["APP-1", "APP-2", "APP-3"]) {
      t.heart.recovery.record("app", id, "review_exhausted", "review rounds ran out", {
        kind: "digest",
        why: "x",
      });
      const card = t.backend.cards.get(`app/${id}`);
      if (!card) throw new Error(`no ${id}`);
      await t.heart.setCardStatus(project, card, "blocked");
    }
    expect(t.heart.safety.breakers.view("app").state).toBe("closed");
    expect(t.notes()).toEqual([]);
  });
});
