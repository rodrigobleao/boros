import type { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, replaceHeart, setup, stopHeart, until } from "../../test/heart-setup";
import { Heart } from "../heart";
import { describeHeartAction } from "./support";

afterEach(stopHeart);

const IDS = ["APP-1", "APP-2", "APP-3", "APP-4", "APP-5"];

const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
const rename = (card: string) => ({
  action: "update_card",
  card,
  reason: "clearer",
  changes: { title: `Renamed ${card}` },
});
const cancel = (card: string) => ({ action: "cancel_card", card, reason: "not wanted" });
/** Two updates and three cancellations. */
const FIVE = [rename("APP-1"), rename("APP-2"), cancel("APP-3"), cancel("APP-4"), cancel("APP-5")];

/** A project with five backlog cards and a head that answers "go" with `actions`. */
async function board(actions: unknown[] = FIVE) {
  const heard: string[] = [];
  const env = setup({
    respond: (_opts, text) => {
      heard.push(text);
      return text.endsWith("go") ? actions.map(block).join("\n") : "ok";
    },
  });
  const project = env.heart.projects.get("app");
  for (const id of IDS)
    await env.backend.createCard(project, {
      ...newCard(id),
      project: "app",
      status: "backlog",
      backlog: "near-term",
      createdAt: "2026-12-08T00:00:00Z",
    } as Card);
  await env.heart.cards(project);
  const head = env.heart.head("app");
  const said = () => env.heart.sessions.messages(head.id).filter((m) => m.role === "system");
  /** The chat's messages that are the result of an action on this card. */
  const results = (card: string) =>
    said().filter((m) =>
      new RegExp(`(Updated|Cancelled|Action \\w+_card \\()\\s*${card}\\b|${card} is`).test(m.text),
    );
  const states = () =>
    env.db.all<{ state: string }>("SELECT state FROM head_actions ORDER BY rowid").map((r) => r.state);
  const card = (id: string) => env.backend.cards.get(`app/${id}`);
  return { ...env, head, heard, said, results, states, card };
}

/** Make the backend never answer the update of one card, and restore it afterwards. */
function hangOn(t: Awaited<ReturnType<typeof board>>, id: string, effectFirst = false) {
  const real = t.backend.setStatus.bind(t.backend);
  let reached = false;
  t.backend.setStatus = async (project, card, status) => {
    if (card.id !== id) return real(project, card, status);
    if (effectFirst) await real(project, card, status);
    reached = true;
    return new Promise<never>(() => {});
  };
  return {
    reached: () => reached,
    release: () => {
      t.backend.setStatus = real;
    },
  };
}

/** The heart stops while the batch runs; another one starts on the same database. */
async function restart(t: Awaited<ReturnType<typeof board>>): Promise<Heart> {
  t.heart.stop();
  const next = new Heart(t.heart.d);
  replaceHeart(next);
  await next.recover();
  await next.idle();
  return next;
}

describe("every head action ends with a result (FIX-104)", () => {
  it("gives the chat one result for each action of a message", async () => {
    const t = await board();
    await t.heart.chat(t.head.id, "go");
    for (const id of IDS) expect(t.results(id), id).toHaveLength(1);
    expect(["APP-3", "APP-4", "APP-5"].map((id) => t.card(id)?.status)).toEqual([
      "cancelled",
      "cancelled",
      "cancelled",
    ]);
    expect(t.states()).toEqual(["done", "done", "done", "done", "done"]);
  });

  it("tells the head which actions are still running when the user writes again", async () => {
    const t = await board();
    const real = t.backend.setStatus.bind(t.backend);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached = false;
    t.backend.setStatus = async (project, card, status) => {
      if (card.id === "APP-4") {
        reached = true;
        await held;
      }
      return real(project, card, status);
    };
    const first = t.heart.chat(t.head.id, "go");
    await until(() => reached);
    await t.heart.chat(t.head.id, "and now?");
    const facts = t.heard.at(-1) ?? "";
    expect(facts).toContain("still running");
    expect(facts).toContain("- Action cancel_card (APP-4)");
    expect(facts).toContain("- Action cancel_card (APP-5)");
    expect(facts).not.toContain("- Action cancel_card (APP-3)");
    release();
    await first;
    expect(t.results("APP-4")).toHaveLength(1);
    expect(t.results("APP-5")).toHaveLength(1);
    expect(t.states()).toEqual(["done", "done", "done", "done", "done"]);
  });

  it("runs the remaining actions in order after a restart, with one result each", async () => {
    const t = await board();
    const hang = hangOn(t, "APP-3");
    void t.heart.chat(t.head.id, "go");
    await until(hang.reached);
    expect(t.states()).toEqual(["done", "done", "running", "pending", "pending"]);
    hang.release();
    await restart(t);
    for (const id of IDS) expect(t.results(id), id).toHaveLength(1);
    expect(["APP-3", "APP-4", "APP-5"].map((id) => t.card(id)?.status)).toEqual([
      "cancelled",
      "cancelled",
      "cancelled",
    ]);
    expect(t.states()).toEqual(["done", "done", "done", "done", "done"]);
  });

  it("keeps the dependency rules for the actions left after a restart", async () => {
    // The update of a card that does not exist fails; the update that makes a card depend on it is held back.
    const t = await board([
      rename("APP-99"),
      cancel("APP-3"),
      { action: "update_card", card: "APP-4", reason: "after it", changes: { dependsOn: ["APP-99"] } },
      cancel("APP-5"),
    ]);
    const hang = hangOn(t, "APP-3");
    void t.heart.chat(t.head.id, "go");
    await until(hang.reached);
    hang.release();
    await restart(t);
    expect(t.states()).toEqual(["failed", "not_run", "done", "done"]);
    expect(t.card("APP-4")?.status).toBe("backlog");
    expect(t.results("APP-4")).toHaveLength(1);
    expect(t.results("APP-4")[0]?.text).toContain("not run: it depends on Action update_card (APP-99)");
  });

  it("reports the outcome of an action that had taken effect before the restart", async () => {
    const t = await board();
    const hang = hangOn(t, "APP-3", true);
    void t.heart.chat(t.head.id, "go");
    await until(hang.reached);
    expect(t.card("APP-3")?.status).toBe("cancelled");
    hang.release();
    await restart(t);
    const [result, ...more] = t.results("APP-3");
    expect(more).toEqual([]);
    expect(result?.text).toContain("it had taken effect before boros restarted");
    expect(result?.text).not.toContain("failed");
    expect(t.states()).toEqual(["done", "done", "done", "done", "done"]);
  });

  it("creates only the cards a restart left to create", async () => {
    const draft = (id: string, title: string) => ({
      id,
      title,
      repo: "web",
      type: "feat",
      backlog: "near-term",
      description: "Later.",
    });
    const t = await board([
      { action: "create_cards", cards: [draft("APP-?1", "One"), draft("APP-?2", "Two")] },
    ]);
    const real = t.backend.createCard.bind(t.backend);
    let reached = false;
    t.backend.createCard = async (project, card) => {
      if (card.title !== "Two") return real(project, card);
      reached = true;
      return new Promise<never>(() => {});
    };
    void t.heart.chat(t.head.id, "go");
    await until(() => reached);
    t.backend.createCard = real;
    await restart(t);
    const titles = [...t.backend.cards.values()].map((c) => c.title);
    expect(titles.filter((title) => title === "One")).toHaveLength(1);
    expect(titles.filter((title) => title === "Two")).toHaveLength(1);
    expect(t.states()).toEqual(["done"]);
  });

  it("reports a confirmation lost with a restart as not run", async () => {
    const t = await board([{ action: "adopt_items", items: ["testing@1.0.0"] }]);
    await t.heart.chat(t.head.id, "go");
    expect(t.states()).toEqual(["waiting"]);
    await restart(t);
    expect(t.states()).toEqual(["not_run"]);
    expect(t.said().at(-1)?.text).toContain("not run: boros restarted before it was confirmed");
  });

  it("ends a rejected confirmation as not run", async () => {
    const t = await board([{ action: "adopt_items", items: ["testing@1.0.0"] }]);
    await t.heart.chat(t.head.id, "go");
    t.heart.rejectAction(t.heart.listPendingActions()[0]?.id ?? "");
    expect(t.states()).toEqual(["not_run"]);
  });
});

describe("a batch that ends with a failed action (FIX-242)", () => {
  it("gives the chat's head one turn of its own with the failures", async () => {
    const t = await board([cancel("APP-99"), cancel("APP-3")]);
    await t.heart.chat(t.head.id, "go");
    await t.heart.idle();
    const turns = t.heard.filter((h) => h.includes("Your last action(s) failed or did not run"));
    expect(turns).toHaveLength(1);
    expect(turns[0]).toContain("APP-99");
    expect(t.card("APP-3")?.status).toBe("cancelled");
  });

  it("gives the head no extra turn when every action worked", async () => {
    const t = await board([cancel("APP-3")]);
    await t.heart.chat(t.head.id, "go");
    await t.heart.idle();
    expect(t.heard.filter((h) => h.includes("failed or did not run"))).toHaveLength(0);
  });
});

describe("a lick all interview whose action keeps failing (FIX-242)", () => {
  /** A backlog card whose interview promotes it on every turn, while GitHub refuses every promotion. */
  async function failingInterview() {
    const heard: string[] = [];
    const env = setup({
      respond: (opts, text) => {
        if (opts.level !== "planner") return "ok";
        if (text.includes("failed")) heard.push(text);
        return block({
          action: "promote_card",
          card: "APP-1",
          fields: { risk: "low", writeScope: ["src/**"], acceptance: ["it works"], tokenBudget: 300000 },
        });
      },
    });
    env.backend.updateCard = async (_project, card) => {
      throw new Error(`GitHub refused ${card.id}`);
    };
    await env.backend.createCard(env.heart.projects.get("app"), {
      ...newCard("APP-1"),
      project: "app",
      status: "backlog",
      backlog: "near-term",
      createdAt: "2026-12-08T00:00:00Z",
    } as Card);
    const state = () => env.heart.interviews.view("app")?.entries.map((e) => e.state) ?? [];
    return { ...env, heard, state };
  }

  it("gets no failure turn of the heart's once interview.actionRetries is used up", async () => {
    const t = await failingInterview();
    await t.heart.command("app", "lick", "all");
    await until(() => t.state().join() === "waiting");
    await t.heart.idle();
    // The two retries of the default, each asked by the interview's own retry turn: nothing after it gave up.
    expect(t.heard).toHaveLength(2);
    expect(t.heard.filter((h) => h.includes("failed or did not run"))).toHaveLength(0);
  });

  it("gets no failure turn at all with interview.actionRetries 0", async () => {
    const t = await failingInterview();
    t.settings.update({ interview: { actionRetries: 0 } });
    await t.heart.command("app", "lick", "all");
    await until(() => t.state().join() === "waiting");
    await t.heart.idle();
    expect(t.heard).toEqual([]);
  });
});

describe("update_heart cut by its own restart (boros#1657)", () => {
  const update = { action: "update_heart", reason: "newest release" };
  type T = Awaited<ReturnType<typeof board>>;
  /** updateNow answers `outcomes` in order, on every heart the test builds; a null outcome is the process exiting inside it. */
  function updating(t: T, outcomes: ("current" | null)[]) {
    let calls = 0;
    const stub = async () => {
      const next = outcomes[calls++];
      if (next === null || next === undefined) return new Promise<never>(() => {});
      return { outcome: next, release: "v0.1.0", why: null } as never;
    };
    t.heart.updater.updateNow = stub;
    return { calls: () => calls, stub };
  }
  /** The heart a restart boots: it answers updateNow like the one it replaces. */
  async function reboot(t: T, stub: () => Promise<never>): Promise<Heart> {
    t.heart.stop();
    const next = new Heart(t.heart.d);
    replaceHeart(next);
    next.updater.updateNow = stub;
    await next.recover();
    return next;
  }
  it("does not replay the action its own restart cut, and posts nothing in the chat", async () => {
    const t = await board([update]);
    const u = updating(t, [null]);
    void t.heart.chat(t.head.id, "go");
    await until(() => u.calls() === 1);
    expect(t.states()).toEqual(["running"]);
    const next = await reboot(t, u.stub);
    await until(() => t.states().join() === "done");
    await next.idle();
    expect(u.calls()).toBe(1);
    const told = next.sessions
      .messages(t.head.id)
      .filter((m) => m.role === "system")
      .map((m) => m.text);
    expect(told.filter((text) => /taken effect|newest version/.test(text))).toEqual([]);
  });

  /** The nth audit of the heart's undo log goes nowhere: the heart stopped before it was written. */
  function loseAudit(t: T, nth: number) {
    const record = t.heart.undoLog.record.bind(t.heart.undoLog);
    let n = 0;
    t.heart.undoLog.record = (input) =>
      ++n === nth ? ({ ...input, id: "lost", at: new Date().toISOString() } as never) : record(input);
  }

  it("runs the second of two identical updates as a fresh action when it was cut before its own audit", async () => {
    const t = await board([]);
    const u = updating(t, ["current", null]);
    loseAudit(t, 2);
    // A head's message runs a block written twice once, so the batch is opened as a restart finds it.
    const id = t.heart.openBatch(
      "app",
      t.head.id,
      [{ action: update }, { action: update }] as never,
      false,
      true,
    );
    void t.heart.runBatch(id);
    await until(() => u.calls() === 2);
    expect(t.states()).toEqual(["done", "running"]);
    // The first action's entry is not this action's: it runs again, once.
    await reboot(t, u.stub);
    await until(() => u.calls() === 3);
    expect(u.calls()).toBe(3);
  });

  it("ignores an identical entry another chat of the project made before the action began", async () => {
    const t = await board([update]);
    const u = updating(t, [null]);
    // The entry of the other chat is the first record; the action's own audit is the second and is lost.
    loseAudit(t, 2);
    const summary = describeHeartAction(update as never);
    const stamp = t.heart.stampAudit.bind(t.heart);
    t.heart.stampAudit = (...args) => {
      t.heart.undoLog.record({
        project: "app",
        card: "heart",
        action: "update_heart",
        summary,
        before: null,
      });
      stamp(...args);
    };
    void t.heart.chat(t.head.id, "go");
    await until(() => u.calls() === 1);
    await reboot(t, u.stub);
    await until(() => u.calls() === 2);
    expect(u.calls()).toBe(2);
  });
});
