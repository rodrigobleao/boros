import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card, CardDetails } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  approve,
  chatSays,
  createCards,
  git,
  newCard,
  report,
  setup,
  stopHeart,
  until,
} from "../../test/heart-setup";
import type { CardsBackend } from "../core/backend";
import { cardToIssue } from "../github/cards";
import { createApp } from "../server/app";

afterEach(stopHeart);

describe("the head sees and acts on cards (ADR 0012)", () => {
  const SECRET = "sk-ant-abcdefghijklmnopqrstuvwxyz0123";
  const passkeyOnly = { valid: () => true, elevated: () => false };

  /**
   * One card whose fang asks a question on its first turn and finishes once answered. The head answers each
   * message with the action named in it (see `act`).
   */
  async function waitingCard(extra: Partial<Card> = {}) {
    const heard: string[] = [];
    const headHeard: string[] = [];
    let headAction: unknown = null;
    const env = setup({
      respond: (opts, text) => {
        if (opts.level === "planner") {
          headHeard.push(text);
          if (text.endsWith("plan"))
            return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1", extra)] })}\n\`\`\``;
          return headAction ? `On it.\n\`\`\`boros-action\n${JSON.stringify(headAction)}\n\`\`\`` : "ok";
        }
        if (opts.level === "investigator") return approve;
        heard.push(text);
        return heard.length === 1
          ? `Using key ${SECRET}.\n${report("needs_decision", { question: "Which database?", options: ["sqlite", "postgres"], recommendation: "sqlite", lessons: [], irreversible: true })}`
          : report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    const status = () => env.backend.cards.get("app/APP-1")?.status;
    await until(() => status() === "needs_decision");
    const head = env.heart.head("app");
    const { app } = createApp({
      heart: env.heart,
      settings: env.settings,
      passkeys: passkeyOnly as never,
      uiDist: join(env.root, "no-ui"),
      settingsRepo: env.paths.settingsRepo,
    });
    /** The head requests an action; it waits for the user's tap. */
    const act = async (action: unknown) => {
      headAction = action;
      await env.heart.chat(head.id, "do it");
      headAction = null;
      const pending = env.heart.listPendingActions().at(-1);
      if (!pending) throw new Error("no pending action");
      return pending;
    };
    const fang = () => env.heart.sessions.list("app").find((x) => x.kind === "fang")?.id ?? "";
    const say = async (action: unknown) => {
      headAction = action;
      await env.heart.chat(head.id, "do it");
      headAction = null;
    };
    return { ...env, heard, headHeard, status, head, app, act, fang, say };
  }

  function addReadyCard(t: Awaited<ReturnType<typeof waitingCard>>): void {
    t.backend.cards.set("app/APP-2", {
      ...(t.backend.cards.get("app/APP-1") as Card),
      id: "APP-2",
      title: "Card APP-2",
      status: "ready",
      writeScope: ["lib/**"],
    });
  }

  it("writes masked status files that only heads can read, and tells the head what is stuck", async () => {
    const t = await waitingCard();
    const project = t.heart.projects.get("app");
    await t.heart.status.write(project);
    const dir = t.heart.status.dir("app");
    const cards = readFileSync(join(dir, "cards.md"), "utf8");
    expect(cards).toContain("## APP-1 Card APP-1");
    expect(cards).toContain("- status: needs_decision");
    // The head edits cards with update_card, which replaces lists: it must see them whole.
    expect(cards).toContain("- write scope: src/**");
    expect(cards).toContain("- acceptance:\n  - it works");
    expect(cards).toContain("waiting for an answer: Which database?");
    expect(cards).toMatch(/- tokens: [\d,]+ of 300,000 budget/);
    expect(cards).toContain("- changed files in the worktree: src/a.ts");
    expect(cards).toContain("- last fang report: needs_decision: did it");
    const transcript = readFileSync(join(dir, "APP-1.transcript.md"), "utf8");
    expect(transcript).toContain("Using key [REDACTED ANTHROPIC KEY]");
    expect(transcript).not.toContain(SECRET);

    // The head reads its own status folder; fangs and reviewers never read any.
    const started = t.fake.sessions;
    const fang = started.find((o) => o.level === "executor");
    expect(fang?.sandbox.deniedReads).toContain(t.paths.status);
    const head = started.filter((o) => o.level === "planner").at(-1);
    expect(head?.readDirs).toContain(dir);
    expect(head?.sandbox.deniedReads).not.toContain(t.paths.status);
    expect(head?.instructions).toContain(join(dir, "cards.md"));

    await t.heart.chat(t.head.id, "how are we?");
    expect(t.headHeard.at(-1)).toContain("Stuck cards");
    expect(t.headHeard.at(-1)).toContain("APP-1 (needs_decision): Which database?");
    // The facts reach the agent, not the user's message in the chat.
    expect(t.heart.sessions.messages(t.head.id).some((m) => m.text.includes("Stuck cards"))).toBe(false);
  });

  it("notifies a fang waiting on a one-way door's final step as time sensitive", async () => {
    const t = await waitingCard();
    const sent = t.heart.notifier.list().filter((n) => n.title === "APP-1 needs you");
    expect(sent.map((n) => [n.event, n.level])).toEqual([["card.one_way_door", "time_sensitive"]]);
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  it("serves a card's details with the live state of its fang, masking secrets", async () => {
    const t = await waitingCard({ acceptance: [`calls the API with ${SECRET}`] });
    const res = await t.app.request("/api/cards/app/APP-1");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(SECRET);
    const details = CardDetails.parse(JSON.parse(text));
    expect(details.card).toMatchObject({ id: "APP-1", status: "needs_decision" });
    expect(details.card.acceptance).toEqual(["calls the API with [REDACTED ANTHROPIC KEY]"]);
    expect(details.fang).toBe(t.fang());
    expect(details.question).toContain("Which database?");
    expect(details.error).toBeNull();
    expect(details.tokens).toBeGreaterThan(0);
    expect(details.report).toBe("needs_decision: did it");
    expect(details.changedFiles).toEqual(["src/a.ts"]);
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  it("serves null live state for a card no fang has worked on, even one only GitHub knows yet", async () => {
    const t = await waitingCard();
    t.backend.cards.set("app/APP-7", {
      ...(t.backend.cards.get("app/APP-1") as Card),
      id: "APP-7",
      status: "backlog",
      writeScope: [],
      acceptance: [],
    });
    const res = await t.app.request("/api/cards/app/APP-7");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      card: { id: "APP-7", status: "backlog" },
      fang: null,
      question: null,
      error: null,
      tokens: null,
      report: null,
      changedFiles: null,
    });
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  it("answers 404 for an unknown card or project", async () => {
    const t = await waitingCard();
    expect((await t.app.request("/api/cards/app/APP-99")).status).toBe(404);
    expect((await t.app.request("/api/cards/nope/APP-1")).status).toBe(404);
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  it("drops cards from the status files once their issue is gone", async () => {
    const t = await waitingCard();
    const project = t.heart.projects.get("app");
    t.backend.cards.set("app/APP-7", {
      ...(t.backend.cards.get("app/APP-1") as Card),
      id: "APP-7",
      status: "ready",
    });
    await t.heart.cards(project);
    t.backend.cards.delete("app/APP-7");
    await t.heart.cards(project);
    await t.heart.status.write(project);
    const cards = readFileSync(join(t.heart.status.dir("app"), "cards.md"), "utf8");
    expect(cards).toContain("## APP-1");
    expect(cards).not.toContain("APP-7");
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  it("never lets the head read a card that is gone, and warns when an action names one", async () => {
    const t = await waitingCard();
    const project = t.heart.projects.get("app");
    t.backend.cards.set("app/APP-7", {
      ...(t.backend.cards.get("app/APP-1") as Card),
      id: "APP-7",
      status: "ready",
    });
    await t.heart.status.write(project);
    await t.heart.cards(project);
    t.backend.cards.delete("app/APP-7");
    // The issue vanished on GitHub after the last write: the next head turn must not see it.
    await t.say({
      action: "update_card",
      card: "APP-1",
      reason: "like APP-7",
      changes: { tokenBudget: 400000 },
    });
    expect(readFileSync(join(t.heart.status.dir("app"), "cards.md"), "utf8")).not.toContain("APP-7");
    expect(chatSays(t.heart, t.head.id, "⚠ Not cards of this project: APP-7")).toBe(true);
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  it("runs commands typed in the head's chat without asking the head", async () => {
    const t = await waitingCard();
    t.backend.cards.set("app/APP-2", {
      ...(t.backend.cards.get("app/APP-1") as Card),
      id: "APP-2",
      title: "Card APP-2",
      status: "ready",
      writeScope: ["lib/**"],
    });
    const heardBefore = t.headHeard.length;
    await t.heart.chat(t.head.id, "eat");
    expect(t.headHeard).toHaveLength(heardBefore);
    expect(t.heart.runningCards()).toContain("app/APP-2");
    const texts = t.heart.sessions.messages(t.head.id).map((m) => `${m.role}: ${m.text}`);
    expect(texts).toContain("user: eat");
    expect(texts).toContain("system: Eating app: running APP-1, APP-2. Each one has its tab under Fangs.");
    await t.heart.chat(t.head.id, "bite APP-9");
    expect(t.heart.sessions.messages(t.head.id).at(-1)?.text).toBe(
      "APP-9 is not a card of app. Check the id on the board or with rattle, then bite it again.",
    );
    await t.heart.command("app", "bask");
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  // The second stands for the message of 2026-12-08: a command written inside a sentence.
  it.each(["eat funciona como?", "eat nos cards que estão prontos, pode ser?"])(
    "runs nothing for %j: the head answers it",
    async (text) => {
      const t = await waitingCard();
      addReadyCard(t);
      await t.heart.chat(t.head.id, text);
      expect(t.headHeard.at(-1)?.endsWith(text)).toBe(true);
      expect(t.heart.runningCards()).not.toContain("app/APP-2");
      expect(chatSays(t.heart, t.head.id, "Eating app")).toBe(false);
      await t.heart.chat(t.fang(), "sqlite");
      await t.heart.idle();
    },
  );

  it.each([
    [{ command: "eat" }, "eat: Eating app: running APP-1, APP-2."],
    [{ command: "bite", card: "APP-2" }, "bite APP-2: Next: APP-2 Card APP-2"],
    [{ command: "bite", card: "APP-9" }, "bite APP-9: APP-9 is not a card of app."],
    [{ command: "bask" }, "bask: Paused: running cards finish, no new card starts."],
    [{ command: "resume" }, "resume: Nothing of app is paused for quota."],
    [{ command: "lick_all", lane: "long-term" }, "lick all long-term: No long-term backlog card"],
  ])("runs %o asked in words and gives the head its result at once", async (fields, result) => {
    const t = await waitingCard();
    addReadyCard(t);
    const heardBefore = t.headHeard.length;
    await t.say({ action: "run_command", ...fields });
    // The fake head repeats the action in its report: it must not run twice.
    expect(t.headHeard).toHaveLength(heardBefore + 2);
    expect(t.headHeard.at(-1)).toContain(result);
    expect(chatSays(t.heart, t.head.id, result)).toBe(true);
    expect(chatSays(t.heart, t.head.id, "run_command rejected")).toBe(true);
    expect(t.heart.listPendingActions()).toEqual([]);
    await t.heart.command("app", "bask");
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  it("tells the head why a command it ran failed", async () => {
    const t = await waitingCard();
    t.backend.cards.set("app/APP-2", { ...(t.backend.cards.get("app/APP-1") as Card), id: "APP-2" });
    t.heart.command = async () => {
      throw new Error("GitHub is unreachable");
    };
    await t.say({ action: "run_command", command: "eat" });
    expect(t.headHeard.at(-1)).toContain("eat failed: GitHub is unreachable");
  });

  it("offers a run button when the intent is unclear, and runs only on the tap", async () => {
    const t = await waitingCard();
    addReadyCard(t);
    const pending = await t.act({ action: "run_command", command: "eat", offer: true });
    expect(pending).toMatchObject({ confirm: "tap", summary: "Run `eat`", sessionId: t.head.id });
    expect(t.heart.runningCards()).not.toContain("app/APP-2");
    await t.heart.approveAction(pending.id);
    expect(t.heart.runningCards()).toContain("app/APP-2");
    expect(chatSays(t.heart, t.head.id, "eat: Eating app: running APP-1, APP-2.")).toBe(true);
    await t.heart.command("app", "bask");
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });

  it("answers a waiting fang at once, listing the reply in the digest without undo", async () => {
    const t = await waitingCard();
    await t.say({ action: "reply_fang", card: "APP-1", text: "sqlite" });
    expect(t.heart.listPendingActions()).toEqual([]);
    await t.heart.idle();
    expect(t.heard[1]).toContain("The user answered: sqlite");
    expect(t.status()).toBe("done");
    await t.heart.chat(t.head.id, "next");
    expect(t.headHeard.at(-1)).toContain("Answered APP-1's fang (U-2 in the digest).");
    const digest = await t.heart.digestOf("app");
    const reply = digest.items.find((i) => i.ref === "U-2");
    expect(reply).toMatchObject({ kind: "action", verbs: [] });
    await expect(t.heart.undo("U-2")).rejects.toThrow("cannot be undone");
  });

  it("keeps a reply to a waiting fang in its history as the user's message", async () => {
    const t = await waitingCard();
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
    expect(t.heart.sessions.messages(t.fang()).filter((m) => m.role === "user")).toEqual([
      expect.objectContaining({ text: "sqlite" }),
    ]);
  });

  it("cancels a running card at once, keeping its work on the branch, and records it for undo", async () => {
    const t = await waitingCard();
    await t.say({ action: "cancel_card", card: "APP-1", reason: "duplicate of APP-2" });
    expect(t.heart.listPendingActions()).toEqual([]);
    await t.heart.idle();
    expect(t.status()).toBe("cancelled");
    expect(t.heard).toHaveLength(1);
    expect(t.backend.comments.some((c) => c.body.includes("duplicate of APP-2"))).toBe(true);
    expect(git(t.code, "ls-tree", "-r", "--name-only", "feat/APP-1-card-app-1")).toContain("src/a.ts");
    expect(t.backend.prs).toHaveLength(0);
    expect(t.heart.undoLog.list("app").map((e) => e.action)).toEqual(["create_cards", "cancel_card"]);
  });

  it("closes a running card as done, stopping its fang and keeping its work on the branch", async () => {
    const t = await waitingCard();
    const commit = git(t.code, "rev-parse", "main").trim();
    await t.say({ action: "close_card", card: "APP-1", commit, reason: "fixed by hand" });
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.heard).toHaveLength(1);
    expect(git(t.code, "ls-tree", "-r", "--name-only", "feat/APP-1-card-app-1")).toContain("src/a.ts");
    expect(t.backend.prs).toHaveLength(0);
    expect(t.heart.undoLog.list("app").map((e) => e.action)).toEqual(["create_cards", "close_card"]);
  });

  it("updates a running card's budget and criteria, and the issue, at once", async () => {
    const t = await waitingCard();
    await t.say({
      action: "update_card",
      card: "APP-1",
      reason: "the fang needs more room",
      changes: { tokenBudget: 900000, acceptance: ["it works", "it is fast"] },
    });
    expect(t.backend.cards.get("app/APP-1")).toMatchObject({
      tokenBudget: 900000,
      acceptance: ["it works", "it is fast"],
      status: "needs_decision",
      risk: "low",
    });
    expect(t.backend.comments.at(-1)?.body).toContain("Changed: acceptance, tokenBudget.");
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
    expect(t.status()).toBe("done");
  });

  it("reports card actions on finished or unknown cards to the head, and keeps Face ID for releases", async () => {
    const t = await waitingCard();
    await t.say({ action: "cancel_card", card: "APP-9", reason: "x" });
    expect(chatSays(t.heart, t.head.id, "Action cancel_card failed: app has no card APP-9")).toBe(true);
    // Only criteria, dependencies, scope and budget can change: anything else is refused before it runs.
    await t.say({ action: "update_card", card: "APP-1", reason: "x", changes: { risk: "low" } });
    expect(t.heart.undoLog.list("app").map((e) => e.action)).toEqual(["create_cards"]);

    await t.say({ action: "release", version: "v1.0.0", notes: "first" });
    const release = t.heart.listPendingActions().at(-1);
    expect(release?.confirm).toBe("biometric");
    expect((await t.app.request(`/api/actions/${release?.id}/approve`, { method: "POST" })).status).toBe(403);
    await t.heart.chat(t.fang(), "sqlite");
    await t.heart.idle();
  });
});

describe("backlog cards (ADR 0020)", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
  const idea = (id: string, backlog: string, extra: Record<string, unknown> = {}) => ({
    id,
    title: `Idea ${id}`,
    repo: "web",
    type: "feat",
    description: `What ${id} is about.`,
    backlog,
    ...extra,
  });
  const fields = {
    writeScope: ["src/**"],
    acceptance: ["it works"],
    tokenBudget: 400000,
    risk: "medium",
    skills: ["implement-card"],
  };

  function backlogHead() {
    const fangHeard: string[] = [];
    let next = "ok";
    const env = setup({
      respond: (opts, text) => {
        if (opts.level === "planner") {
          const answer = next;
          next = "ok";
          return answer;
        }
        if (opts.level === "investigator") return approve;
        fangHeard.push(text);
        return report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    const head = env.heart.head("app");
    const say = async (answer: string) => {
      next = answer;
      await env.heart.chat(head.id, "do it");
    };
    const chat = () =>
      env.heart.sessions
        .messages(head.id)
        .filter((m) => m.role === "system")
        .map((m) => m.text);
    const card = (id: string) => env.backend.cards.get(`app/${id}`);
    /** The head creates cards: they exist at once (ADR 0026). */
    const create = async (...cards: unknown[]) => {
      await say(block({ action: "create_cards", cards }));
    };
    return { ...env, head, say, create, chat, card, fangHeard };
  }

  it("creates backlog cards from an id, title, repo, type and description, in their lane", async () => {
    const t = backlogHead();
    await t.say(
      block({ action: "create_cards", cards: [idea("APP-1", "near-term"), idea("APP-2", "long-term")] }),
    );
    expect(t.card("APP-1")).toMatchObject({
      status: "backlog",
      backlog: "near-term",
      description: "What APP-1 is about.",
      writeScope: [],
      acceptance: [],
    });
    expect(t.card("APP-2")).toMatchObject({ status: "backlog", backlog: "long-term" });
    expect(t.chat()).toContain(
      "Created 2 card(s): APP-1 (#1, backlog near-term), APP-2 (#2, backlog long-term)",
    );
  });

  it("refuses a backlog card without a description", async () => {
    const t = backlogHead();
    await t.say(block({ action: "create_cards", cards: [idea("APP-1", "near-term", { description: "" })] }));
    expect(t.card("APP-1")).toBeUndefined();
    expect(
      t.chat().some((m) => m.startsWith("Action create_cards (APP-1) rejected: cards.0.description")),
    ).toBe(true);
  });

  it("still requires the full fields of a ready card", async () => {
    const t = backlogHead();
    await t.say(block({ action: "create_cards", cards: [newCard("APP-1", { writeScope: [] })] }));
    expect(t.card("APP-1")).toBeUndefined();
    expect(t.chat().some((m) => m.includes("cards.0.writeScope"))).toBe(true);
  });

  it("never starts a backlog card: not with eat, nor with bite", async () => {
    const t = backlogHead();
    await t.say(block({ action: "create_cards", cards: [idea("APP-1", "near-term")] }));
    expect(await t.heart.command("app", "eat")).toContain("nothing started");
    expect(await t.heart.command("app", "bite")).toContain("No card is ready");
    expect(await t.heart.command("app", "bite", "APP-1")).toBe(
      "APP-1 is backlog, not ready. Lick it to make it Ready (`lick APP-1` in a chat), then bite it again.",
    );
    await t.heart.idle();
    expect(t.heart.runningCards()).toEqual([]);
    expect(t.fangHeard).toEqual([]);
    expect(t.card("APP-1")?.status).toBe("backlog");
    await t.heart.command("app", "bask");
  });

  it("lists backlog cards in the head's status file with their lane and description", async () => {
    const t = backlogHead();
    await t.say(block({ action: "create_cards", cards: [idea("APP-1", "long-term")] }));
    const project = t.heart.projects.get("app");
    await t.heart.cards(project);
    await t.heart.status.write(project);
    const cards = readFileSync(join(t.heart.status.dir("app"), "cards.md"), "utf8");
    expect(cards).toContain("## APP-1 Idea APP-1");
    expect(cards).toContain("- status: backlog · lane: long-term");
    expect(cards).toContain("- description: What APP-1 is about.");
  });

  it("promotes a backlog card to Ready with its full fields at once", async () => {
    const t = backlogHead();
    await t.say(block({ action: "create_cards", cards: [idea("APP-1", "near-term")] }));
    await t.say(block({ action: "promote_card", card: "APP-1", fields }));
    expect(t.heart.listPendingActions()).toEqual([]);
    const promoted = t.card("APP-1");
    expect(promoted).toMatchObject({
      status: "ready",
      writeScope: ["src/**"],
      acceptance: ["it works"],
      tokenBudget: 400000,
      risk: "medium",
      skills: ["implement-card"],
      description: "What APP-1 is about.",
    });
    expect(promoted?.backlog).toBeUndefined();
    expect(t.backend.comments.at(-1)?.body).toContain("promoted this card from the near-term backlog");
  });

  it("never bites a card by id while it waits for another card", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"), newCard("APP-2", { dependsOn: ["APP-1"] }));
    expect(await t.heart.command("app", "bite", "APP-2")).toBe(
      "APP-2 cannot start yet: it waits for APP-1 (ready). Bite those first, or eat app: it starts once they are done.",
    );
    await t.heart.idle();
    expect(t.fangHeard).toEqual([]);
    expect(t.card("APP-2")?.status).toBe("ready");
    await t.heart.command("app", "bask");
  });

  it("refuses cards that depend on a cancelled or unknown card", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"));
    const project = t.heart.projects.get("app");
    const one = t.card("APP-1");
    if (one) await t.backend.setStatus(project, one, "cancelled");
    await t.create(newCard("APP-2", { dependsOn: ["APP-1"] }), newCard("APP-3", { dependsOn: ["APP-9"] }));
    expect(t.card("APP-2")).toBeUndefined();
    expect(t.chat().some((m) => m.includes("APP-2 depends on APP-1 (cancelled)"))).toBe(true);
  });

  it("accepts a dependency on a card created in the same action", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"), newCard("APP-2", { dependsOn: ["APP-1"] }));
    expect(t.card("APP-2")?.dependsOn).toEqual(["APP-1"]);
  });

  it("refuses to promote a card that depends on a cancelled card", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"), idea("APP-2", "near-term"));
    const project = t.heart.projects.get("app");
    const one = t.card("APP-1");
    if (one) await t.backend.setStatus(project, one, "cancelled");
    await t.say(
      block({ action: "promote_card", card: "APP-2", fields: { ...fields, dependsOn: ["APP-1"] } }),
    );
    expect(t.chat().some((m) => m.includes("APP-2 depends on APP-1 (cancelled)"))).toBe(true);
    expect(t.card("APP-2")?.status).toBe("backlog");
  });

  it("refuses cards that consume a contract no card produces, naming the contracts that exist", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1", { produces: ["contract:auth-api@v1"] }));
    await t.create(newCard("APP-2", { consumes: ["the auth API from APP-1"] }));
    expect(t.card("APP-2")).toBeUndefined();
    expect(
      t
        .chat()
        .some(
          (m) =>
            m.includes("APP-2 consumes the auth API from APP-1, which no unfinished or done card produces") &&
            m.includes("(contract:auth-api@v1)"),
        ),
    ).toBe(true);
  });

  it("accepts a contract produced by a card of the same action", async () => {
    const t = backlogHead();
    await t.create(
      newCard("APP-1", { produces: ["contract:api@v1"] }),
      newCard("APP-2", { consumes: ["contract:api@v1"] }),
    );
    expect(t.card("APP-2")?.consumes).toEqual(["contract:api@v1"]);
  });

  it("refuses to promote a card that consumes a contract no card produces", async () => {
    const t = backlogHead();
    await t.create(idea("APP-1", "near-term"));
    await t.say(
      block({ action: "promote_card", card: "APP-1", fields: { ...fields, consumes: ["nothing@v1"] } }),
    );
    expect(
      t
        .chat()
        .some((m) => m.includes("APP-1 consumes nothing@v1, which no unfinished or done card produces")),
    ).toBe(true);
    expect(t.card("APP-1")?.status).toBe("backlog");
  });

  it("fixes a card's contracts, title and description in place, on the same issue", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1", { produces: ["contract:api@v1"] }), newCard("APP-2"));
    const issue = t.card("APP-2")?.issue;
    await t.say(
      block({
        action: "update_card",
        card: "APP-2",
        reason: "it uses APP-1's API",
        changes: {
          consumes: ["contract:api@v1"],
          produces: ["contract:ui@v1"],
          title: "Use the API",
          description: "The screen calls the API.",
        },
      }),
    );
    expect(t.card("APP-2")).toMatchObject({
      id: "APP-2",
      issue,
      status: "ready",
      title: "Use the API",
      description: "The screen calls the API.",
      consumes: ["contract:api@v1"],
      produces: ["contract:ui@v1"],
    });
    expect(t.backend.comments.at(-1)?.body).toMatch(/Changed: .*consumes.*produces/);
  });

  it("refuses an update whose consumes no card produces, keeping the card as it was", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1", { produces: ["contract:api@v1"] }), newCard("APP-2"));
    await t.say(
      block({ action: "update_card", card: "APP-2", reason: "x", changes: { consumes: ["contract:API"] } }),
    );
    expect(
      t.chat().some((m) => m.includes("APP-2 consumes contract:API") && m.includes("(contract:api@v1)")),
    ).toBe(true);
    expect(t.card("APP-2")?.consumes).toEqual([]);
  });

  it("never lists a Ready card as skipped when a running or done card produces its contract", async () => {
    const t = backlogHead();
    const project = t.heart.projects.get("app");
    const stored = (id: string, extra: Partial<Card>) =>
      Card.parse({
        ...newCard(id),
        project: "app",
        status: "ready",
        createdAt: "2026-12-05T00:00:00Z",
        ...extra,
      });
    await t.backend.createCard(project, stored("APP-1", { status: "done", produces: ["contract:api@v1"] }));
    await t.backend.createCard(
      project,
      stored("APP-2", { status: "in_progress", produces: ["contract:ui@v1"] }),
    );
    await t.backend.createCard(
      project,
      stored("APP-3", { consumes: ["contract:api@v1"], writeScope: ["a/**"] }),
    );
    await t.backend.createCard(
      project,
      stored("APP-4", { consumes: ["contract:ui@v1"], writeScope: ["b/**"] }),
    );
    await t.backend.createCard(project, stored("APP-5", { consumes: ["nobody's"], writeScope: ["c/**"] }));
    const rattle = await t.heart.command("app", "rattle");
    expect(rattle).toContain("- skipped: APP-5: it consumes nobody's");
    expect(rattle).not.toContain("skipped: APP-3");
    expect(rattle).not.toContain("skipped: APP-4");
  });

  it("skips only a Ready card whose contract nobody produces: every other card runs", async () => {
    const t = backlogHead();
    const project = t.heart.projects.get("app");
    const stored = (id: string, extra: Partial<Card>) =>
      Card.parse({
        ...newCard(id),
        project: "app",
        status: "ready",
        createdAt: "2026-12-05T00:00:00Z",
        ...extra,
      });
    await t.backend.createCard(project, stored("APP-1", { produces: ["contract:api@v1"] }));
    await t.backend.createCard(
      project,
      stored("APP-2", { consumes: ["the API of APP-1"], writeScope: ["docs/**"] }),
    );

    const reply = await t.heart.command("app", "eat");
    expect(reply).toContain("Eating app: running APP-1.");
    expect(reply).toContain("- APP-2 consumes the API of APP-1, which no unfinished or done card produces");
    expect(t.heart.runningCards()).not.toContain("app/APP-2");
    expect(await t.heart.command("app", "bite", "APP-2")).toContain(
      "APP-2 cannot start: it consumes the API of APP-1",
    );

    await t.heart.status.write(project);
    const cards = readFileSync(join(t.heart.status.dir("app"), "cards.md"), "utf8");
    expect(cards).toContain(
      "Contracts produced by unfinished or done cards (copy them exactly into consumes):\n- contract:api@v1",
    );
    expect(cards).toContain("- consumes: the API of APP-1 · produces: none");
    expect(cards).toContain("- skipped by the scheduler: it consumes the API of APP-1");
    const digest = await t.heart.digest.view("app");
    expect(digest.idle.some((l) => l.startsWith("APP-2 is skipped: it consumes the API of APP-1"))).toBe(
      true,
    );
    expect(await t.heart.command("app", "rattle")).toContain(
      "- skipped: APP-2: it consumes the API of APP-1",
    );

    await t.heart.command("app", "bask");
    await t.heart.idle();
    expect(t.card("APP-1")?.status).toBe("done");
    expect(t.card("APP-2")?.status).toBe("ready");
  });

  it("never fails on, nor deletes, what others put in the status folder", async () => {
    const t = backlogHead();
    const project = t.heart.projects.get("app");
    const dir = t.heart.status.dir("app");
    mkdirSync(join(dir, ".claude", ".cc-writes"), { recursive: true });
    writeFileSync(join(dir, "notes.txt"), "mine\n");
    writeFileSync(join(dir, "GONE-1.transcript.md"), "stale\n");
    await t.heart.status.write(project);
    expect(existsSync(join(dir, ".claude", ".cc-writes"))).toBe(true);
    expect(existsSync(join(dir, "notes.txt"))).toBe(true);
    expect(existsSync(join(dir, "GONE-1.transcript.md"))).toBe(false);
  });

  it("files a problem of the heart itself as a FIX card for the file it came from, once", async () => {
    const t = backlogHead();
    t.heart.projects.upsert({
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: t.paths.repo, github: "me/boros" }],
    });
    const failure = () => {
      const e = new Error("Path is a directory: rm returned EISDIR /x/.claude");
      e.stack = `Error: Path is a directory\n    at rmSync (node:fs:1:1)\n    at StatusBoard.write (${join(t.paths.repo, "apps/heart/src/status/board.ts")}:102:44)`;
      return e;
    };
    await t.heart.reportProblem(failure(), "status files");
    await t.heart.reportProblem(failure(), "status files");
    const fixes = [...t.backend.cards.values()].filter(
      (c) => c.project === "boros" && c.id.startsWith("FIX-"),
    );
    expect(fixes).toHaveLength(1);
    expect(fixes[0]).toMatchObject({ status: "ready", writeScope: ["apps/heart/src/status/board.ts"] });
    expect(fixes[0]?.acceptance[0]).toContain("EISDIR");
  });

  it("lists the ids of finished cards in the head's status file, so they are never reused", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"), newCard("APP-2"));
    const project = t.heart.projects.get("app");
    const one = t.card("APP-1");
    if (one) await t.backend.setStatus(project, one, "cancelled");
    await t.heart.cards(project);
    await t.heart.status.write(project);
    const cards = readFileSync(join(t.heart.status.dir("app"), "cards.md"), "utf8");
    expect(cards).toContain("Ids of done and cancelled cards (never reuse them): APP-1");
  });

  it("promotes a card that one listing from GitHub left out", async () => {
    const t = backlogHead();
    await t.say(block({ action: "create_cards", cards: [idea("APP-1", "near-term")] }));
    const list = t.backend.listCards.bind(t.backend);
    let calls = 0;
    t.backend.listCards = async (project) => {
      const cards = await list(project);
      // The chat refreshes the board first (call 0); the promotion's own read (call 1) leaves the card out.
      return calls++ === 1 ? cards.filter((c) => c.id !== "APP-1") : cards;
    };
    await t.say(block({ action: "promote_card", card: "APP-1", fields }));
    expect(t.card("APP-1")?.status).toBe("ready");
    expect(t.logged.some((l) => l.startsWith("warn") && l.includes("APP-1"))).toBe(true);
  });

  it("logs a head action that fails", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"));
    await t.say(block({ action: "promote_card", card: "APP-1", fields }));
    expect(t.logged).toContainEqual(expect.stringMatching(/^warn .*APP-1 is ready, not in the backlog/));
  });

  it("removes a cancelled card's worktree, keeping its unfinished work on its branch", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"));
    // Left by a run the heart no longer tracks (a restart, say), with work never committed.
    const worktree = join(t.paths.worktrees, "app", "APP-1");
    git(t.code, "worktree", "add", "-q", "-b", "feat/APP-1-left", worktree, "main");
    writeFileSync(join(worktree, "left.ts"), "left\n");

    await t.say(block({ action: "cancel_card", card: "APP-1", reason: "not needed" }));
    expect(t.card("APP-1")?.status).toBe("cancelled");
    expect(existsSync(worktree)).toBe(false);
    expect(git(t.code, "log", "-1", "--format=%s", "feat/APP-1-left")).toContain("wip(APP-1)");
    expect(git(t.code, "ls-tree", "-r", "--name-only", "feat/APP-1-left")).toContain("left.ts");
  });

  it("refuses to promote a card that is not in the backlog", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"));
    await t.say(block({ action: "promote_card", card: "APP-1", fields }));
    expect(t.chat().some((m) => m.includes("APP-1 is ready, not in the backlog"))).toBe(true);
  });

  it("edits a backlog card in place with update_card, keeping it in the backlog", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"), idea("APP-2", "near-term"));
    const issue = t.card("APP-2")?.issue;
    await t.say(
      block({
        action: "update_card",
        card: "APP-2",
        reason: "it grew",
        changes: {
          title: "Bigger idea",
          description: "More of it.",
          acceptance: ["it is bigger"],
          dependsOn: ["APP-1"],
          lane: "long-term",
          priorityCritical: true,
        },
      }),
    );
    expect(t.card("APP-2")).toMatchObject({
      issue,
      status: "backlog",
      backlog: "long-term",
      title: "Bigger idea",
      description: "More of it.",
      acceptance: ["it is bigger"],
      dependsOn: ["APP-1"],
      priorityCritical: true,
      writeScope: [],
    });
    expect(t.backend.comments.at(-1)?.body).toMatch(/Changed: .*priorityCritical, lane/);
  });

  it("sets and removes a card's model override with update_card, audited like the UI's pin", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"));
    const pin = { runtime: "fake", model: "fake" };
    await t.say(
      block({ action: "update_card", card: "APP-1", reason: "needs it", changes: { modelOverride: pin } }),
    );
    expect(t.card("APP-1")?.modelOverride).toEqual(pin);
    await t.say(
      block({ action: "update_card", card: "APP-1", reason: "no longer", changes: { modelOverride: null } }),
    );
    expect(t.card("APP-1")?.modelOverride).toBeUndefined();
    expect(t.heart.undoLog.list("app").map((e) => e.action)).toEqual([
      "create_cards",
      "update_card",
      "update_card",
    ]);
  });

  it("shows the head what it may replace on a backlog card: criteria, dependencies and priority", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"), idea("APP-2", "near-term"));
    await t.say(
      block({
        action: "update_card",
        card: "APP-2",
        reason: "x",
        changes: { acceptance: ["first", "second"], dependsOn: ["APP-1"], priorityCritical: true },
      }),
    );
    const project = t.heart.projects.get("app");
    await t.heart.cards(project);
    await t.heart.status.write(project);
    const cards = readFileSync(join(t.heart.status.dir("app"), "cards.md"), "utf8");
    expect(cards).toContain("- status: backlog · lane: near-term · priority: critical");
    expect(cards).toContain("- depends on: APP-1");
    expect(cards).toContain("- acceptance:\n  - first\n  - second");
  });

  it("refuses a lane on a card that is not in the backlog", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1"));
    await t.say(block({ action: "update_card", card: "APP-1", reason: "x", changes: { lane: "long-term" } }));
    expect(t.chat().some((m) => m.includes("APP-1 is ready: only a backlog card has a lane"))).toBe(true);
    expect(t.card("APP-1")?.backlog).toBeUndefined();
  });

  it("undoes an edit of a backlog card, restoring its lane", async () => {
    const t = backlogHead();
    await t.create(idea("APP-1", "near-term"));
    await t.say(block({ action: "update_card", card: "APP-1", reason: "x", changes: { lane: "long-term" } }));
    const entry = t.heart.undoLog.list("app").find((e) => e.action === "update_card");
    await t.heart.undo(entry?.id ?? "");
    expect(t.card("APP-1")).toMatchObject({ status: "backlog", backlog: "near-term" });
  });

  it.each([
    { from: false, to: true, listed: "priority critical" },
    { from: true, to: false, listed: "priority normal" },
  ])("changes a Ready card to $listed with update_card, and undo restores it", async (c) => {
    const t = backlogHead();
    await t.create(newCard("APP-1", { priorityCritical: c.from }));
    await t.say(
      block({ action: "update_card", card: "APP-1", reason: "x", changes: { priorityCritical: c.to } }),
    );
    expect(t.card("APP-1")).toMatchObject({ status: "ready", priorityCritical: c.to });
    expect(t.backend.comments.at(-1)?.body).toContain("Changed: priorityCritical.");
    const entry = t.heart.undoLog.list("app").find((e) => e.action === "update_card");
    expect(entry).toMatchObject({ card: "APP-1", undoable: true });
    expect(entry?.summary).toContain(c.listed);

    await t.heart.undo(entry?.id ?? "");
    expect(t.card("APP-1")).toMatchObject({ status: "ready", priorityCritical: c.from });
  });

  it("starts a Ready fix made critical with update_card before an older one", async () => {
    const t = backlogHead();
    await t.create(newCard("APP-1", { type: "fix" }), newCard("APP-2", { type: "fix" }));
    await t.say(
      block({ action: "update_card", card: "APP-2", reason: "x", changes: { priorityCritical: true } }),
    );
    expect(await t.heart.command("app", "bite")).toContain("APP-2");
    await t.heart.idle();
    expect(t.card("APP-1")?.status).toBe("ready");
  });

  it("decides a backlog card's write scope only by promoting it", async () => {
    const t = backlogHead();
    await t.say(block({ action: "create_cards", cards: [idea("APP-1", "near-term")] }));
    await t.say(
      block({ action: "update_card", card: "APP-1", reason: "x", changes: { writeScope: ["src/**"] } }),
    );
    expect(t.chat().some((m) => m.includes("promote it with promote_card"))).toBe(true);
    expect(t.card("APP-1")?.writeScope).toEqual([]);
  });

  it("refuses a promotion without the fields the interview decides", async () => {
    const t = backlogHead();
    await t.say(block({ action: "create_cards", cards: [idea("APP-1", "near-term")] }));
    await t.say(block({ action: "promote_card", card: "APP-1", fields: { writeScope: ["src/**"] } }));
    expect(t.heart.listPendingActions()).toEqual([]);
    expect(
      t.chat().some((m) => m.startsWith("Action promote_card (APP-1) rejected: fields.acceptance")),
    ).toBe(true);
  });
});

describe("a failed action stops the ones that depend on it (FIX-49)", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
  const idea = (id: string, description: string) => ({
    id,
    title: `Idea ${id}`,
    repo: "web",
    type: "feat",
    description,
    backlog: "near-term",
  });
  /** HEART-77 takes over what HEART-31 was about, then HEART-31 is cancelled: both in one message. */
  const absorb = block({
    action: "update_card",
    card: "APP-77",
    reason: "it takes over APP-31",
    changes: { description: "Operator actions, and diagnosing failures." },
  });
  const retire = block({ action: "cancel_card", card: "APP-31", reason: "folded into APP-77" });

  async function twoIdeas() {
    let next = "ok";
    const env = setup({
      respond: (opts) => {
        if (opts.level !== "planner") return "ok";
        const answer = next;
        next = "ok";
        return answer;
      },
    });
    const head = env.heart.head("app");
    const say = async (...blocks: string[]) => {
      next = blocks.join("\n");
      await env.heart.chat(head.id, "do it");
    };
    const chat = () =>
      env.heart.sessions
        .messages(head.id)
        .filter((m) => m.role === "system")
        .map((m) => m.text);
    const card = (id: string) => env.backend.cards.get(`app/${id}`);
    await say(
      block({
        action: "create_cards",
        cards: [idea("APP-31", "Diagnose failures."), idea("APP-77", "Operator actions.")],
      }),
    );
    const failUpdates = () => {
      const update = env.backend.updateCard.bind(env.backend);
      env.backend.updateCard = async (...args: Parameters<CardsBackend["updateCard"]>) => {
        if (args[1].id === "APP-77") throw new Error("GitHub refused APP-77");
        return update(...args);
      };
    };
    return { ...env, say, chat, card, failUpdates };
  }

  it("updates the backlog card that takes over, then cancels the other (HEART-31/HEART-77)", async () => {
    const t = await twoIdeas();
    await t.say(absorb, retire);
    expect(t.card("APP-77")).toMatchObject({
      status: "backlog",
      description: "Operator actions, and diagnosing failures.",
    });
    expect(t.card("APP-31")?.status).toBe("cancelled");
  });

  it("never cancels a card whose replacement was not updated, and says why", async () => {
    const t = await twoIdeas();
    t.failUpdates();
    await t.say(absorb, retire);
    expect(t.card("APP-31")?.status).toBe("backlog");
    expect(t.chat()).toContain(
      "Action cancel_card (APP-31) not run: it depends on Action update_card (APP-77), which failed: GitHub refused APP-77. Fix that and send both again.",
    );
  });

  it("holds the cancellation back even when it is written first", async () => {
    const t = await twoIdeas();
    t.failUpdates();
    await t.say(retire, absorb);
    expect(t.card("APP-31")?.status).toBe("backlog");
  });

  it("does not run a command on a card whose update failed", async () => {
    const t = await twoIdeas();
    t.failUpdates();
    await t.say(absorb, block({ action: "run_command", command: "bite", card: "APP-77" }));
    expect(t.chat()).toContain(
      "Action run_command not run: it depends on Action update_card (APP-77), which failed: GitHub refused APP-77. Fix that and send both again.",
    );
  });

  it("runs a command after the message's cancellations", async () => {
    const t = await twoIdeas();
    const seen: Array<string | undefined> = [];
    t.heart.command = async () => {
      seen.push(t.card("APP-31")?.status);
      return "ok";
    };
    await t.say(block({ action: "run_command", command: "eat" }), retire);
    expect(seen).toEqual(["cancelled"]);
  });

  it("runs a cancel whose reason only mentions the card a refused block was to change", async () => {
    const t = await twoIdeas();
    await t.say(
      block({ action: "update_card", card: "APP-77", reason: "x", changes: { type: "fix" } }),
      retire,
    );
    expect(t.card("APP-31")?.status).toBe("cancelled");
    expect(t.chat().some((m) => m.startsWith("Action cancel_card (APP-31) not run"))).toBe(false);
  });

  it("keeps a card that a failed action takes content from", async () => {
    const t = await twoIdeas();
    t.failUpdates();
    await t.say(
      block({ action: "update_card", card: "APP-77", reason: "x", changes: { description: "With APP-31." } }),
      block({ action: "cancel_card", card: "APP-31", reason: "no longer needed" }),
    );
    expect(t.card("APP-31")?.status).toBe("backlog");
  });

  it("skips what depends on a skipped action", async () => {
    const t = await twoIdeas();
    t.failUpdates();
    await t.say(
      absorb,
      block({
        action: "update_card",
        card: "APP-31",
        reason: "moved to APP-77",
        changes: { title: "Moved" },
      }),
      block({ action: "update_card", card: "APP-31", reason: "again", changes: { title: "Moved twice" } }),
    );
    expect(t.card("APP-31")?.title).toBe("Idea APP-31");
  });

  it("runs a cancel whose reason names a card that could not be created", async () => {
    const t = await twoIdeas();
    await t.say(
      block({ action: "create_cards", cards: [newCard("APP-?1", { dependsOn: ["APP-999"] })] }),
      block({ action: "cancel_card", card: "APP-31", reason: "replaced by APP-?1" }),
    );
    expect(t.card("APP-31")?.status).toBe("cancelled");
  });

  it("still runs the actions that do not depend on the failed one", async () => {
    const t = await twoIdeas();
    t.failUpdates();
    await t.say(
      block({ action: "update_card", card: "APP-77", reason: "x", changes: { title: "Renamed" } }),
      block({ action: "cancel_card", card: "APP-31", reason: "not wanted" }),
    );
    expect(t.card("APP-31")?.status).toBe("cancelled");
  });
});

describe("create_spec: a docs pull request per repository and one card per phase (ADR 0036)", () => {
  const spec = (over: Record<string, unknown> = {}) => ({
    name: "photo-albums",
    title: "Photo albums",
    input: "Let people group photos into albums",
    stories: [
      {
        title: "Create an album",
        priority: 2,
        description: "A person groups their photos into a named album.",
        scenarios: [
          'Given a signed-in person, When they create an album named "Trip", Then "Trip" is listed',
        ],
      },
      {
        title: "Share an album",
        priority: 1,
        description: "A person shares an album by link.",
        scenarios: ["Given an album, When it is shared, Then a link is shown"],
      },
    ],
    requirements: ["System MUST let people create albums"],
    plan: { summary: "Albums over the existing photo store." },
    phases: [
      { kind: "setup", tasks: [{ description: "Add the zip dependency in package.json" }] },
      {
        kind: "story",
        story: 1,
        tasks: [{ description: "Create the Album model in src/albums/album.ts" }],
      },
      // Comes later in tasks.md, but goes first: P1, and it shares a file with story 1.
      { kind: "story", story: 2, tasks: [{ description: "Share links in src/albums/album.ts" }] },
      { kind: "polish", tasks: [{ description: "Documentation updates in docs/albums.md" }] },
    ],
    ...over,
  });
  const action = (specs: unknown[]) => ({ action: "create_spec", version: "v0.5", specs });

  function specSetup() {
    let headAction: unknown = null;
    let reviews = 0;
    const env = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return headAction ? `\`\`\`boros-action\n${JSON.stringify(headAction)}\n\`\`\`` : "ok";
        if (opts.level === "investigator") {
          reviews++;
          return approve;
        }
        throw new Error("no fang may run for a spec's docs pull request");
      },
    });
    const head = env.heart.head("app");
    const say = async (a: unknown) => {
      headAction = a;
      await env.heart.chat(head.id, "write the spec");
      headAction = null;
      await env.heart.idle();
    };
    const cards = () => [...env.backend.cards.values()];
    return { ...env, head, say, cards, reviews: () => reviews };
  }

  it("rejects an invalid spec with the reader's errors and writes nothing", async () => {
    const t = specSetup();
    await t.say(
      action([
        spec({
          phases: [
            { kind: "setup", tasks: [{ description: "Add the zip dependency in package.json" }] },
            { kind: "story", story: 3, tasks: [{ description: "Create src/albums/album.ts" }] },
          ],
        }),
      ]),
    );
    expect(chatSays(t.heart, t.head.id, "create_spec failed")).toBe(true);
    expect(chatSays(t.heart, t.head.id, "tasks.md:")).toBe(true);
    expect(chatSays(t.heart, t.head.id, "User Story 3 is not in spec.md")).toBe(true);
    expect(t.cards()).toEqual([]);
    expect(t.backend.prs).toEqual([]);
    expect(git(t.code, "branch", "--list", "docs/*")).toBe("");
  });

  it("commits the spec to the next free number on its own branch and merges its docs pull request", async () => {
    const t = specSetup();
    mkdirSync(join(t.code, "specs/004-older"), { recursive: true });
    writeFileSync(join(t.code, "specs/004-older/spec.md"), "# older\n");
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "an older spec");
    await t.say(action([spec()]));
    const branch = "docs/SPEC-1-spec-photo-albums";
    expect(t.backend.prs).toEqual([expect.objectContaining({ branch, merged: true })]);
    const files = git(t.code, "ls-tree", "-r", "--name-only", branch).split("\n");
    expect(files).toEqual(
      expect.arrayContaining([
        "specs/005-photo-albums/spec.md",
        "specs/005-photo-albums/plan.md",
        "specs/005-photo-albums/tasks.md",
      ]),
    );
    expect(t.backend.cards.get("app/SPEC-1")).toMatchObject({ status: "done", type: "docs" });
    expect(t.reviews()).toBe(1);
    expect(t.fake.sessions.filter((o) => o.level === "executor")).toHaveLength(0);
    expect(t.heart.leases()).toEqual([]);
    expect(chatSays(t.heart, t.head.id, "SPEC-1: the spec specs/005-photo-albums — merged")).toBe(true);
  });

  it("does not merge a spec whose CI fails, and leaves its docs card blocked", async () => {
    const t = specSetup();
    t.backend.checkStates = ["failure", "failure", "failure"];
    await t.say(action([spec()]));
    expect(t.backend.prs[0]?.merged).toBe(false);
    expect(t.backend.cards.get("app/SPEC-1")?.status).toBe("blocked");
    expect(chatSays(t.heart, t.head.id, "SPEC-1: the spec specs/001-photo-albums — CI failed")).toBe(true);
  });

  it("creates one card per phase at once, naming its spec and phase, with the reader's dependencies", async () => {
    const t = specSetup();
    await t.say(action([spec()]));
    const phases = t.cards().filter((c) => c.spec);
    const byPhase = new Map(phases.map((c) => [c.spec?.phase, c]));
    expect([...byPhase.keys()].sort()).toEqual(["US1", "US2", "polish", "setup"]);
    const id = (phase: string) => byPhase.get(phase)?.id ?? "";
    for (const c of phases) {
      expect(c.spec?.dir).toBe("specs/001-photo-albums");
      expect(c.status).toBe("ready");
      expect(c.version).toBe("v0.5");
      // None starts before its spec is merged.
      expect(c.dependsOn).toContain("SPEC-1");
      expect(cardToIssue(c, { kind: "native", unresolvedDeps: [] }).body).toContain(
        `Spec: \`specs/001-photo-albums\`, phase \`${c.spec?.phase}\``,
      );
    }
    expect(byPhase.get("setup")?.dependsOn).toEqual(["SPEC-1"]);
    expect(byPhase.get("US2")?.dependsOn).toEqual(["SPEC-1", id("setup")]);
    expect(byPhase.get("US1")?.dependsOn).toEqual(["SPEC-1", id("setup"), id("US2")]);
    expect(byPhase.get("polish")?.dependsOn).toEqual(["SPEC-1", id("US1"), id("US2")]);
    expect(byPhase.get("US1")?.writeScope).toEqual(["src/albums/album.ts"]);
    expect(byPhase.get("US1")?.acceptance).toEqual([
      'Given a signed-in person, When they create an album named "Trip", Then "Trip" is listed',
    ]);
  });

  it("writes one spec per repository, each with its own docs pull request", async () => {
    const t = specSetup();
    const other = join(t.root, "Dev/api");
    mkdirSync(join(other, "src"), { recursive: true });
    writeFileSync(join(other, "README.md"), "# api\n");
    git(other, "init", "-q", "-b", "main");
    git(other, "-c", "user.name=t", "-c", "user.email=t@t", "add", "-A");
    git(other, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
    git(other, "config", "user.name", "t");
    git(other, "config", "user.email", "t@t");
    const project = t.heart.projects.get("app");
    const [web] = project.repos;
    t.heart.projects.upsert({
      ...project,
      repos: [...project.repos, { name: "api", path: other, github: "acme/api" }],
    });
    await t.say(action([spec({ repo: web?.name }), spec({ repo: "api", name: "album-api" })]));
    expect(t.backend.prs.map((p) => p.branch).sort()).toEqual([
      "docs/SPEC-1-spec-photo-albums",
      "docs/SPEC-6-spec-album-api",
    ]);
    expect(git(other, "ls-tree", "-r", "--name-only", "docs/SPEC-6-spec-album-api")).toContain(
      "specs/001-album-api/tasks.md",
    );
    expect(t.cards().filter((c) => c.repo === "api" && c.spec)).toHaveLength(4);
  });
});
