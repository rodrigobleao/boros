import { join } from "node:path";
import { Card } from "@boros/shared";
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
import { memoryStore } from "../memory/actions";
import { createApp } from "../server/app";

afterEach(stopHeart);

describe("the user edits backlog and Ready cards", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;

  /** APP-1 is Ready, APP-2 a near-term backlog card. The fang waits for an answer, so a bitten card stays running. */
  async function editable() {
    const headHeard: string[] = [];
    let next = "ok";
    const env = setup({
      respond: (opts, text) => {
        if (opts.level === "planner") {
          headHeard.push(text);
          const answer = next;
          next = "ok";
          return answer;
        }
        if (opts.level === "investigator") return approve;
        return report("needs_decision", {
          question: "Which?",
          options: ["a", "b"],
          recommendation: "a",
          irreversible: true,
        });
      },
    });
    const head = env.heart.head("app");
    const say = async (answer: string) => {
      next = answer;
      await env.heart.chat(head.id, "do it");
    };
    await say(
      block({
        action: "create_cards",
        cards: [
          newCard("APP-1"),
          {
            id: "APP-2",
            title: "Idea",
            repo: "web",
            type: "feat",
            description: "An idea.",
            backlog: "near-term",
          },
        ],
      }),
    );
    const events: unknown[] = [];
    env.heart.hub.subscribe("*", (msg) => {
      if (msg.type === "card.updated") events.push(msg);
    });
    const { app } = createApp({
      heart: env.heart,
      settings: env.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(env.root, "no-ui"),
      settingsRepo: env.paths.settingsRepo,
    });
    const edit = async (id: string, body: unknown, project = "app") => {
      const res = await app.request(`/api/cards/${project}/${id}/edit`, {
        method: "POST",
        body: typeof body === "string" ? body : JSON.stringify(body),
        headers: { "content-type": "application/json" },
      });
      return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: string } };
    };
    const card = (id: string) => env.backend.cards.get(`app/${id}`);
    const snapshot = () => structuredClone({ cards: [...env.backend.cards], comments: env.backend.comments });
    return { ...env, head, say, headHeard, events, app, edit, card, snapshot };
  }

  it("updates a backlog card's title, description and lane, with only a passkey session's tap", async () => {
    const t = await editable();
    const res = await t.edit("APP-2", { title: "Better idea", description: "More.", lane: "long-term" });
    expect(res).toEqual({ status: 200, body: { ok: true } });
    expect(t.card("APP-2")).toMatchObject({
      title: "Better idea",
      description: "More.",
      backlog: "long-term",
      status: "backlog",
    });
    expect(t.backend.comments).toEqual([
      { card: "APP-2", body: "edited by the user: title, description, lane" },
    ]);
  });

  it("updates a Ready card's title, description, token budget and critical priority", async () => {
    const t = await editable();
    const changes = { title: "Sharper", description: "Why.", tokenBudget: 5000, priorityCritical: true };
    expect((await t.edit("APP-1", changes)).status).toBe(200);
    expect(t.card("APP-1")).toMatchObject({ ...changes, status: "ready", acceptance: ["it works"] });
    expect(t.backend.comments.at(-1)?.body).toBe(
      "edited by the user: title, description, tokenBudget, priorityCritical",
    );
  });

  it("publishes card.updated and tells the head which fields changed with its next turn, not in its chat", async () => {
    const t = await editable();
    await t.edit("APP-1", { tokenBudget: 5000 });
    expect(t.events).toEqual([{ type: "card.updated", project: "app", cardId: "APP-1", status: "ready" }]);
    // The user's own edit is not echoed in the Boros Head chat (boros#1600).
    expect(chatSays(t.heart, t.head.id, "The user edited")).toBe(false);
    await t.heart.chat(t.head.id, "what now?");
    expect(t.headHeard.at(-1)).toContain("The user edited APP-1: tokenBudget.");
  });

  it.each([
    ["lane on a Ready card", "APP-1", { lane: "long-term" }, "lane cannot be edited on a ready card"],
    ["a token budget on a backlog card", "APP-2", { tokenBudget: 5 }, "cannot be edited on a backlog card"],
    ["priority on a backlog card", "APP-2", { priorityCritical: true }, "cannot be edited on a backlog card"],
    ["acceptance", "APP-1", { title: "x", acceptance: ["y"] }, "acceptance"],
    ["the write scope", "APP-1", { writeScope: ["**"] }, "writeScope"],
    ["dependencies", "APP-2", { dependsOn: ["APP-1"] }, "dependsOn"],
    ["an empty title", "APP-1", { title: "  " }, "title"],
    ["a title of several lines", "APP-1", { title: "a\nb" }, "single line"],
    ["a zero token budget", "APP-1", { tokenBudget: 0 }, "tokenBudget"],
    ["a negative token budget", "APP-1", { tokenBudget: -1 }, "tokenBudget"],
    [
      "acceptance smuggled in a description",
      "APP-1",
      { description: "## Acceptance criteria\n- no" },
      "headings",
    ],
    ["no field at all", "APP-1", {}, "at least one field"],
    ["a body that is not JSON", "APP-1", "{", "JSON"],
    ["an unknown card", "APP-99", { title: "x" }, "app has no card APP-99"],
  ])("rejects %s and changes nothing", async (_name, id, body, error) => {
    const t = await editable();
    const before = t.snapshot();
    const res = await t.edit(id, body);
    expect(res.status).toBe(400);
    expect(res.body.error).toContain(`cannot edit app/${id}: `);
    expect(res.body.error).toContain(error);
    expect(t.snapshot()).toEqual(before);
    expect(t.events).toEqual([]);
  });

  it("rejects an unknown project", async () => {
    const t = await editable();
    const res = await t.edit("APP-1", { title: "x" }, "nope");
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("cannot edit nope/APP-1: ");
  });

  it("rejects a card that started running, and changes nothing", async () => {
    const t = await editable();
    await t.heart.command("app", "bite", "APP-1");
    // Launched, but possibly still Ready on the board.
    const early = await t.edit("APP-1", { title: "x" });
    expect(early.status).toBe(400);
    expect(early.body.error).toContain("APP-1 is running");
    await until(() => t.card("APP-1")?.status === "needs_decision");
    const late = await t.edit("APP-1", { title: "x" });
    expect(late.status).toBe(400);
    expect(late.body.error).toContain("APP-1 is needs_decision: only backlog and Ready cards can be edited");
    expect(t.card("APP-1")?.title).toBe("Card APP-1");
    expect(t.backend.comments.some((c) => c.body.startsWith("edited by the user"))).toBe(false);
  });

  it("does not start a card while its edit is being saved", async () => {
    const t = await editable();
    const update = t.backend.updateCard.bind(t.backend);
    let reply = "";
    t.backend.updateCard = async (project, card) => {
      reply = await t.heart.command("app", "bite", "APP-1");
      await update(project, card);
    };
    expect((await t.edit("APP-1", { title: "x" })).status).toBe(200);
    expect(reply).toContain("APP-1 is being edited");
    expect(t.heart.runningCards()).toEqual([]);
  });

  it("renames a retried card", async () => {
    const t = await editable();
    t.db.kvSet("retry:app/APP-1", JSON.stringify({ reason: "again", blocked: "ci", found: true }));
    expect((await t.edit("APP-1", { title: "Renamed" })).status).toBe(200);
    expect((await t.card("APP-1"))?.title).toBe("Renamed");
  });
});

describe("audit instead of approval (ADR 0026)", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
  const idea = (id: string) => ({
    id,
    title: `Idea ${id}`,
    repo: "web",
    type: "feat",
    description: `What ${id} is about.`,
    backlog: "near-term",
  });
  const fields = {
    writeScope: ["src/**"],
    acceptance: ["it works"],
    tokenBudget: 400000,
    risk: "medium",
    skills: ["implement-card"],
  };

  function planningHead() {
    const heard: string[] = [];
    let next = "ok";
    const env = setup({
      respond: (_opts, text) => {
        heard.push(text);
        const answer = next;
        next = "ok";
        return answer;
      },
    });
    const head = env.heart.head("app");
    const say = async (action: unknown) => {
      next = block(action);
      await env.heart.chat(head.id, "do it");
    };
    const create = (...cards: unknown[]) => say({ action: "create_cards", cards });
    const nextTurn = async () => {
      await env.heart.chat(head.id, "and then?");
      return heard.at(-1) ?? "";
    };
    const ids = () => [...env.backend.cards.values()].map((c) => c.id);
    const card = (id: string) => env.backend.cards.get(`app/${id}`);
    const project = env.heart.projects.get("app");
    return { ...env, head, say, create, nextTurn, ids, card, project };
  }

  it("creates Ready cards at once, without a pending tap, and records each one for undo", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"), newCard("APP-2", { dependsOn: ["APP-1"] }), idea("APP-3"));
    expect(t.heart.listPendingActions()).toEqual([]);
    expect(t.ids()).toEqual(["APP-1", "APP-2", "APP-3"]);
    expect(t.card("APP-1")?.status).toBe("ready");
    const log = t.heart.undoLog.list("app");
    expect(log.map((e) => [e.id, e.card, e.action, e.undoable])).toEqual([
      ["U-1", "APP-1", "create_cards", true],
      ["U-2", "APP-2", "create_cards", true],
    ]);
    expect(log[0]?.summary).toContain('APP-1 "Card APP-1": risk low');
    expect(await t.nextTurn()).toContain(
      "- Created 3 card(s): APP-1 (#1), APP-2 (#2), APP-3 (#3, backlog near-term)",
    );
  });

  it("warns the head about named cards that do not exist, but not about the ones being created", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"), newCard("APP-2", { dependsOn: ["APP-1", "APP-9"] }));
    expect(chatSays(t.heart, t.head.id, "⚠ Not cards of this project: APP-9.")).toBe(true);
    expect(chatSays(t.heart, t.head.id, "Not cards of this project: APP-1")).toBe(false);
  });

  it("undoes a created card that has not started by cancelling it", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    const entry = await t.heart.undo("U-1");
    expect(t.card("APP-1")?.status).toBe("cancelled");
    expect(entry.undoNote).toBe("APP-1 was cancelled.");
    expect(t.heart.undoLog.list("app", true)).toEqual([]);
    await expect(t.heart.undo("U-1")).rejects.toThrow("already undone");
    expect(await t.nextTurn()).toContain("The user undid U-1");
  });

  it("undoes an action whose digest item expired after routineExpiryDays (HEART-80)", async () => {
    let now = new Date(2026, 11, 3, 12);
    let asked = false;
    const create = block({ action: "create_cards", cards: [newCard("APP-1")] });
    const env = setup(
      {
        respond: () => {
          if (asked) return "ok";
          asked = true;
          return create;
        },
      },
      undefined,
      { now: () => now },
    );
    await env.heart.chat(env.heart.head("app").id, "do it");
    const [before] = env.heart.undoLog.list("app", true);
    expect(before?.id).toBe("U-1");
    expect((await env.heart.digestOf("app")).items.map((i) => i.ref)).toContain("U-1");
    now = new Date(2026, 11, 11, 12);
    expect((await env.heart.digestOf("app")).items.map((i) => i.ref)).not.toContain("U-1");
    expect(env.heart.undoLog.list("app", true)).toEqual([before]);
    const entry = await env.heart.undo("U-1");
    expect(entry.undoNote).toBe("APP-1 was cancelled.");
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("cancelled");
  });

  it("cancels a created card that already started, saying its work stays on its branch", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    await t.backend.setStatus(t.project, t.card("APP-1") as Card, "in_progress");
    const entry = await t.heart.undo("U-1");
    expect(t.card("APP-1")?.status).toBe("cancelled");
    expect(entry.undoNote).toContain("its work stays on its branch");
  });

  it("returns an unstarted promoted card to its backlog lane with its previous issue body", async () => {
    const t = planningHead();
    await t.create(idea("APP-1"));
    const before = t.card("APP-1") as Card;
    await t.say({ action: "promote_card", card: "APP-1", fields });
    expect(t.card("APP-1")?.status).toBe("ready");
    const updated: Card[] = [];
    const update = t.backend.updateCard.bind(t.backend);
    t.backend.updateCard = async (project, card) => {
      updated.push(card);
      return update(project, card);
    };
    const [entry] = t.heart.undoLog.list("app");
    await t.heart.undo(entry?.id ?? "");
    expect(t.card("APP-1")).toMatchObject({
      status: "backlog",
      backlog: "near-term",
      description: before.description,
      writeScope: [],
      acceptance: [],
    });
    expect(updated.at(-1)).toMatchObject({ status: "backlog", acceptance: [], writeScope: [] });
  });

  it("cancels a promoted card that already started", async () => {
    const t = planningHead();
    await t.create(idea("APP-1"));
    await t.say({ action: "promote_card", card: "APP-1", fields });
    await t.backend.setStatus(t.project, t.card("APP-1") as Card, "blocked");
    const [entry] = t.heart.undoLog.list("app");
    await t.heart.undo(entry?.id ?? "");
    expect(t.card("APP-1")?.status).toBe("cancelled");
  });

  it("closes an unfinished card as done when its commit is on the default branch", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    const commit = git(t.code, "rev-parse", "main").trim();
    await t.say({
      action: "close_card",
      card: "APP-1",
      commit: commit.slice(0, 10),
      reason: "landed in #12",
    });
    expect(t.heart.listPendingActions()).toEqual([]);
    expect(t.card("APP-1")?.status).toBe("done");
    expect(t.backend.comments.at(-1)?.body).toContain(commit);
    expect(t.backend.comments.at(-1)?.body).toContain("landed in #12");
    const digest = await t.heart.digestOf("app");
    const entry = t.heart.undoLog.list("app").find((e) => e.action === "close_card");
    expect(digest.items.find((i) => i.ref === entry?.id)?.verbs).toContain("undo");
    expect(digest.items.filter((i) => i.kind === "merged")).toEqual([]);

    await t.heart.undo(entry?.id ?? "");
    expect(t.card("APP-1")?.status).toBe("ready");
  });

  it("reads the default branch from origin, fetching it first", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    const remote = join(t.root, "origin.git");
    git(t.root, "init", "-q", "--bare", "-b", "main", remote);
    git(t.code, "remote", "add", "origin", remote);
    git(t.code, "push", "-q", "origin", "main");
    const other = join(t.root, "other");
    git(t.root, "clone", "-q", remote, other);
    git(other, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "fix", "--allow-empty");
    git(other, "push", "-q", "origin", "main");
    const commit = git(other, "rev-parse", "HEAD").trim();
    await t.say({ action: "close_card", card: "APP-1", commit, reason: "merged by hand" });
    expect(t.card("APP-1")?.status).toBe("done");
  });

  it("rejects closing a card with a commit that is not on the default branch", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    git(t.code, "checkout", "-q", "-b", "side");
    git(t.code, "commit", "-qm", "side work", "--allow-empty");
    const commit = git(t.code, "rev-parse", "HEAD").trim();
    git(t.code, "checkout", "-q", "main");
    await t.say({ action: "close_card", card: "APP-1", commit, reason: "x" });
    expect(
      chatSays(t.heart, t.head.id, `Action close_card failed: commit ${commit} is not on the default branch`),
    ).toBe(true);
    expect(t.card("APP-1")?.status).toBe("ready");
    expect(t.heart.undoLog.list("app").map((e) => e.action)).toEqual(["create_cards"]);
  });

  it("rejects closing a card with a commit its repository does not have", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    await t.say({ action: "close_card", card: "APP-1", commit: "0123456789", reason: "x" });
    expect(chatSays(t.heart, t.head.id, "commit 0123456789 is not on the default branch")).toBe(true);
    expect(t.card("APP-1")?.status).toBe("ready");
  });

  it("restores an updated card's previous fields on GitHub", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    await t.say({
      action: "update_card",
      card: "APP-1",
      reason: "more room",
      changes: { tokenBudget: 900000, acceptance: ["it works", "it is fast"] },
    });
    expect(t.card("APP-1")?.tokenBudget).toBe(900000);
    const entry = t.heart.undoLog.list("app").find((e) => e.action === "update_card");
    await t.heart.undo(entry?.id ?? "");
    expect(t.card("APP-1")).toMatchObject({ tokenBudget: 300000, acceptance: ["it works"], status: "ready" });
    expect(t.backend.comments.at(-1)?.body).toContain("restored this card's previous fields");
  });

  it("brings a cancelled card back when its cancel is undone", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"), idea("APP-2"));
    await t.say({ action: "cancel_card", card: "APP-1", reason: "not needed" });
    await t.say({ action: "cancel_card", card: "APP-2", reason: "not needed" });
    expect(t.card("APP-1")?.status).toBe("cancelled");
    const cancels = t.heart.undoLog.list("app").filter((e) => e.action === "cancel_card");
    await t.heart.undo(cancels[0]?.id ?? "");
    await t.heart.undo(cancels[1]?.id ?? "");
    expect(t.card("APP-1")?.status).toBe("ready");
    expect(t.card("APP-2")?.status).toBe("backlog");
  });

  it("keeps the undo log and the digest across a restart", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    await t.heart.digest.sync("app");
    t.heart.stop();
    const again = new Heart({
      paths: t.paths,
      db: t.db,
      settings: t.settings,
      backend: t.backend,
      adapters: { fake: t.fake },
      update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
    });
    replaceHeart(again);
    again.projects.upsert({ slug: "app", name: "App", repos: t.project.repos });
    expect(again.undoLog.list("app").map((e) => e.id)).toEqual(["U-1"]);
    const digest = await again.digestOf("app");
    expect(digest.items.map((i) => [i.kind, i.ref, i.verbs])).toEqual([["action", "U-1", ["undo"]]]);
    await again.undo("U-1");
    expect(t.card("APP-1")?.status).toBe("cancelled");
  });

  it("lists decisions first, then actions, failures and merged cards, and empties as items are acknowledged", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"), newCard("APP-2"), newCard("APP-3"));
    t.heart.decisions.ledger.record({
      project: "app",
      card: "APP-1",
      kind: "database",
      question: "Which database?",
      options: ["sqlite", "postgres"],
      choice: "sqlite",
      rationale: "small",
      sources: [],
      confidence: "medium",
      reversalCost: "low",
      door: "two-way",
      status: "provisional",
      origin: "judge",
    });
    const [, two, three] = [t.card("APP-1"), t.card("APP-2"), t.card("APP-3")] as Card[];
    await t.backend.setStatus(t.project, two as Card, "blocked");
    await t.heart.cards(t.project);
    t.heart.digest.recordMerged("app", three as Card);

    const digest = await t.heart.digestOf("app");
    expect(digest.items.map((i) => i.kind)).toEqual([
      "decision",
      "action",
      "action",
      "action",
      "failure",
      "merged",
    ]);
    expect(digest.items[0]).toMatchObject({
      ref: "D-1",
      verbs: ["accept", "swap"],
      swapOptions: ["postgres"],
    });
    expect(digest.idle.some((l) => l.startsWith("APP-1: app is not eating"))).toBe(true);

    const first = digest.items[0]?.id ?? 0;
    expect(await t.heart.digestAct("app", first, "accept")).toBe("D-1 accepted: sqlite");
    expect(t.heart.decisions.ledger.get("D-1")?.status).toBe("accepted");
    t.heart.acknowledgeDigest("app", [digest.items[1]?.id ?? 0]);
    expect((await t.heart.digestOf("app")).items).toHaveLength(4);
    t.heart.acknowledgeDigest("app", "all");
    expect((await t.heart.digestOf("app")).items).toEqual([]);
    expect(t.heart.digest.stats("app")[0]).toMatchObject({ audited: 1, swapped: 0, vetoRate: 0 });
  });

  it("undoes an action from the digest and serves the digest to the app and the CLI", async () => {
    const t = planningHead();
    await t.create(newCard("APP-1"));
    const token = "a".repeat(64);
    const { app } = createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(t.root, "no-ui"),
      settingsRepo: t.paths.settingsRepo,
      cliToken: token,
    });
    const listed = await app.request("/api/projects/app/digest?open=1");
    const digest = (await listed.json()) as { items: Array<{ id: number; ref: string }> };
    const item = digest.items.find((i) => i.ref === "U-1");
    const undone = await app.request(`/api/projects/app/digest/items/${item?.id}/undo`, { method: "POST" });
    expect(undone.status).toBe(200);
    expect(t.card("APP-1")?.status).toBe("cancelled");

    const cli = await app.request("/api/cli/digest", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ project: "app" }),
    });
    const reply = ((await cli.json()) as { reply: string }).reply;
    expect(reply).not.toContain("Actions to undo");
    expect(reply).toContain("Quota: ");
  });

  it("accepts several decisions from the digest at once, or none when an id is not an open decision (HEART-147)", async () => {
    let now = new Date(2026, 11, 3, 12);
    const env = setup({ respond: () => "ok" }, undefined, { now: () => now });
    await env.heart.chat(env.heart.head("app").id, "hello");
    const decide = (question: string, door: "one-way" | "two-way") =>
      env.heart.decisions.ledger.record({
        project: "app",
        card: "APP-1",
        kind: "database",
        question,
        options: ["sqlite", "postgres"],
        choice: "sqlite",
        rationale: "small",
        sources: [],
        confidence: "medium",
        reversalCost: "low",
        door,
        status: "provisional",
        origin: "judge",
      });
    decide("Which database?", "two-way");
    decide("Which store?", "one-way");
    decide("Which cache?", "two-way");
    env.heart.digest.recordMerged("app", { id: "APP-9", title: "Card APP-9" });
    now = new Date(2026, 11, 5, 12);
    const { app } = createApp({
      heart: env.heart,
      settings: env.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(env.root, "no-ui"),
      settingsRepo: env.paths.settingsRepo,
      cliToken: "a".repeat(64),
    });
    const accept = (items: number[]) =>
      app.request("/api/projects/app/digest/accept", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items }),
      });
    const before = await env.heart.digestOf("app");
    const id = (ref: string) => before.items.find((i) => i.ref === ref)?.id ?? 0;
    expect(before.items[0]).toMatchObject({ ref: "D-2", pinned: true });

    const refused = await accept([id("D-1"), id("APP-9"), 999]);
    expect(refused.status).toBe(400);
    const error = ((await refused.json()) as { error: string }).error;
    expect(error).toContain(`#${id("APP-9")}`);
    expect(error).toContain("#999");
    expect(error).not.toContain(`#${id("D-1")}`);
    expect(env.heart.decisions.ledger.get("D-1")?.status).toBe("provisional");
    expect((await env.heart.digestOf("app")).items).toHaveLength(4);
    expect(env.heart.digest.stats("app")).toEqual([]);

    const done = await accept([id("D-1"), id("D-2")]);
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ accepted: ["D-1", "D-2"] });
    expect(env.heart.decisions.ledger.get("D-1")?.status).toBe("accepted");
    expect(env.heart.decisions.ledger.get("D-2")?.status).toBe("accepted");
    expect(env.heart.decisions.ledger.get("D-3")?.status).toBe("provisional");
    expect(
      env.heart.d.db.all("SELECT decision, verdict FROM digest_audits WHERE project = 'app' ORDER BY rowid"),
    ).toEqual([
      { decision: "D-1", verdict: "accepted" },
      { decision: "D-2", verdict: "accepted" },
    ]);
    expect((await env.heart.digestOf("app")).items.map((i) => i.ref)).toEqual(["D-3", "APP-9"]);

    // An item already accepted is no longer an open decision item.
    expect((await accept([id("D-1")])).status).toBe(400);
  });

  it("keeps Face ID for a release, a new project and a rescue", async () => {
    const t = planningHead();
    await t.say({ action: "release", version: "v1.0.0", notes: "first" });
    await t.say({ action: "start_rescue", goal: "fix main" });
    expect(t.heart.listPendingActions().map((p) => [p.action.action, p.confirm])).toEqual([
      ["release", "biometric"],
      ["start_rescue", "biometric"],
    ]);
  });
});

describe("head memory actions", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
  const remember = {
    action: "remember",
    name: "no-semicolons",
    description: "The user wants no semicolons",
    type: "preference",
    body: "Write code without semicolons.",
  };

  function memoryHead() {
    let next = "ok";
    const env = setup({
      respond: () => {
        const answer = next;
        next = "ok";
        return answer;
      },
    });
    const head = env.heart.head("app");
    const say = async (action: unknown) => {
      next = block(action);
      await env.heart.chat(head.id, "do it");
    };
    const items = () => memoryStore(env.heart).list({ project: "app" }).items;
    return { ...env, head, say, items };
  }

  it("remembers at once, records the source chat and lists it in the digest", async () => {
    const t = memoryHead();
    await t.say(remember);
    const [item] = t.items();
    expect(item?.name).toBe("no-semicolons");
    expect(item?.body).toBe("Write code without semicolons.");
    expect(item?.source).toContain(t.head.id);
    const [entry] = t.heart.undoLog.list("app");
    expect([entry?.card, entry?.action, entry?.undoable]).toEqual(["no-semicolons", "remember", true]);
  });

  it("rejects a remember with an existing name and tells the head to use update", async () => {
    const t = memoryHead();
    await t.say(remember);
    await t.say({ ...remember, body: "Another body." });
    expect(chatSays(t.heart, t.head.id, "already exists")).toBe(true);
    expect(chatSays(t.heart, t.head.id, "use update")).toBe(true);
    expect(t.items()[0]?.body).toBe("Write code without semicolons.");
  });

  it("updates an item and undo restores its previous content", async () => {
    const t = memoryHead();
    await t.say(remember);
    await t.say({ action: "update", name: "no-semicolons", body: "Semicolons only where required." });
    expect(t.items()[0]?.body).toBe("Semicolons only where required.");
    await t.heart.undo("U-2");
    expect(t.items()[0]?.body).toBe("Write code without semicolons.");
  });

  it("forgets an item and undo brings it back", async () => {
    const t = memoryHead();
    await t.say(remember);
    await t.say({ action: "forget", name: "no-semicolons" });
    expect(t.items()).toEqual([]);
    await t.heart.undo("U-2");
    expect(t.items()[0]?.body).toBe("Write code without semicolons.");
  });

  it("removes a remembered item when its remember is undone", async () => {
    const t = memoryHead();
    await t.say(remember);
    await t.heart.undo("U-1");
    expect(t.items()).toEqual([]);
  });
});

describe("switching self-consumption off and on (boros#1204)", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
  const IDS = ["APP-1", "APP-2"];
  const TOKEN = "a".repeat(64);

  /**
   * Self-consumption on, two Ready low-risk cards with their own write scopes. The head answers "do it" with the
   * action set by `say`; `started` lists the cards whose fang ran, in order; `cli` posts to the CLI's endpoint.
   */
  async function switchable() {
    const started: string[] = [];
    let next = "ok";
    const idOf = (cwd: string | undefined) => IDS.find((id) => cwd?.endsWith(id));
    const t = setup({
      respond: (opts) => {
        if (opts.level === "planner") {
          const answer = next;
          next = "ok";
          return answer;
        }
        if (opts.level === "investigator") return approve;
        if (opts.level !== "executor") return "ok";
        const id = idOf(opts.cwd);
        if (id && !started.includes(id)) started.push(id);
        return report("done", { lessons: [] });
      },
      writes: (opts) => {
        const id = idOf(opts.cwd);
        return id ? { [`src/${id}/a.ts`]: `${id}\n` } : {};
      },
    });
    t.settings.update({ selfConsumption: { mode: "on", eligibleRisks: ["low"] } });
    const project = t.heart.projects.get("app");
    for (const [i, id] of IDS.entries())
      await t.backend.createCard(
        project,
        Card.parse({
          ...newCard(id),
          writeScope: [`src/${id}/**`],
          project: "app",
          status: "ready",
          createdAt: `2026-12-0${i + 1}T00:00:00Z`,
        }),
      );
    const head = t.heart.head("app");
    const say = async (action: unknown) => {
      next = block(action);
      await t.heart.chat(head.id, "do it");
    };
    const tick = async () => {
      await t.heart.tick();
      await t.heart.idle();
    };
    const { app } = createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(t.root, "no-ui"),
      settingsRepo: t.paths.settingsRepo,
      cliToken: TOKEN,
    });
    const cli = async (body: unknown) => {
      const res = await app.request("/api/cli/self-consumption", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as { reply?: string; error?: string } };
    };
    const mode = () => t.settings.get().selfConsumption.mode;
    return { ...t, head, say, tick, cli, mode, started };
  }

  const setMode = (value: "on" | "off") => ({
    action: "set_setting",
    path: "selfConsumption.mode",
    value,
    reason: "the user asked",
  });

  it("lets the head switch self-consumption off and on, and the next tick follows it", async () => {
    const t = await switchable();
    await t.say(setMode("off"));
    expect(t.mode()).toBe("off");
    expect(
      chatSays(
        t.heart,
        t.head.id,
        'Set selfConsumption.mode from "on" to "off". It applies at the next tick.',
      ),
    ).toBe(true);
    await t.tick();
    expect(t.started).toEqual([]);

    await t.say(setMode("on"));
    expect(t.mode()).toBe("on");
    await t.tick();
    expect(t.started).toContain("APP-1");
  });

  it("refuses a head's switch of self-consumption on an automatic turn, and changes nothing", async () => {
    const t = await switchable();
    await expect(
      t.heart.executeNow("app", { ...setMode("off"), action: "set_setting" }, t.head.id, new Map(), false),
    ).rejects.toThrow(/a head may switch self-consumption only when the user asks for it/);
    expect(t.mode()).toBe("on");
  });

  it("lets the CLI switch self-consumption off and on through the heart, and the next tick follows it", async () => {
    const t = await switchable();
    const off = await t.cli({ mode: "off", reason: "watching the quota" });
    expect(off).toEqual({
      status: 200,
      body: {
        reply:
          "Self-consumption is off: from the next tick, no card starts by itself; running cards finish and eats go on.",
      },
    });
    expect(t.mode()).toBe("off");
    expect((await t.cli({ mode: "off" })).body.reply).toBe(
      "Self-consumption is already off: nothing changed.",
    );
    await t.tick();
    expect(t.started).toEqual([]);

    const on = await t.cli({ mode: "on" });
    expect(on.body.reply).toBe(
      "Self-consumption is on: from the next tick, boros starts the dispatchable cards by itself.",
    );
    expect(t.mode()).toBe("on");
    await t.tick();
    expect(t.started).toContain("APP-1");
    expect((await t.cli({ mode: "sometimes" })).status).toBe(400);
  });
});
