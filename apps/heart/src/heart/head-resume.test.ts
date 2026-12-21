import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { replaceHeart, setup, stopHeart, until } from "../../test/heart-setup";
import { Heart } from "../heart";
import type { FakeScript } from "../runtimes/fake";
import type { TurnResult } from "../sessions/manager";
import type { HeadAction } from "../sessions/protocol";
import {
  ANSWERING_STORED_NOTE,
  HEAD_MESSAGE_TRANSITIONS,
  type HeadMessageState,
  MAX_RESUMES,
  RELEASED_NOTE,
  RESUMING_NOTE,
  STORED_NOTE,
} from "./head-resume";

afterEach(stopHeart);

const STATES: HeadMessageState[] = ["stored", "running", "interrupted", "resumed", "answered", "failed"];

const follow: HeadAction = {
  action: "create_cards",
  cards: [
    {
      id: "APP-?1",
      title: "Login page",
      repo: "web",
      type: "feat",
      backlog: "near-term",
      description: "A login page.",
    },
  ],
};

/** A heart whose fake Head answers every turn with "answer" and records what it heard. */
function chat() {
  const heard: string[] = [];
  // Kept by the fake runtime by reference: a test changes how the Head answers by changing it.
  const script: FakeScript = {
    respond: (opts, text) => {
      if (opts.level === "planner") heard.push(text);
      return "answer";
    },
  };
  const t = setup(script);
  const head = t.heart.head("app");
  const messages = (h: Heart) => h.sessions.messages(head.id);
  const notes = (h: Heart) =>
    messages(h)
      .filter((m) => m.role === "system")
      .map((m) => m.text);
  const row = (id: string) => t.heart.headMessage(id);
  const rows = () =>
    t.db.all<{ id: string; state: string; origin: string; text: string }>(
      "SELECT id, state, origin, text FROM head_messages ORDER BY created_at, rowid",
    );
  /** A message whose turn the old process ran when it stopped: the row it left behind. */
  const cut = (text: string, state: "running" | "resumed" = "running") => {
    const id = t.heart.recordHeadMessage(head, text, "user", "running");
    if (state === "resumed")
      t.db.run("UPDATE head_messages SET state = 'resumed', attempts = 1 WHERE id = ?", id);
    t.heart.sessionMessage("app", head.id, text, "user");
    return id;
  };
  /** The old process ends; a new heart boots on the same database and recovers. */
  const restart = () => {
    stopHeart();
    const next = new Heart({ ...t.heart.d });
    replaceHeart(next);
    return next;
  };
  const answers = (h: Heart) => messages(h).filter((m) => m.role === "assistant" && m.text === "answer");
  const logins = () => [...t.backend.cards.values()].filter((c) => c.title === "Login page");
  return { ...t, script, head, heard, notes, row, rows, cut, restart, answers, logins };
}

describe("the state of a user message (ADR 0118)", () => {
  it("moves a message only along the ADR's transitions", () => {
    const t = chat();
    for (const from of STATES)
      for (const to of STATES) {
        const id = t.heart.recordHeadMessage(t.head, `${from} to ${to}`, "user", "running");
        t.db.run("UPDATE head_messages SET state = ? WHERE id = ?", from, id);
        const allowed = HEAD_MESSAGE_TRANSITIONS[from].includes(to);
        expect(t.heart.moveHeadMessage(id, to), `${from} → ${to}`).toBe(allowed);
        expect(t.row(id)?.state).toBe(allowed ? to : from);
      }
  });

  it("records the user's message as running during its turn, then answered", async () => {
    const t = chat();
    let during: string | undefined;
    let turns = 0;
    t.script.respond = (opts, text) => {
      if (opts.level === "planner" && text.includes("plan the login page")) {
        during = t.rows().at(-1)?.state;
        turns = t.heart.headTurnsUnderWay();
      }
      return "answer";
    };
    await t.heart.chat(t.head.id, "plan the login page");
    expect(during).toBe("running");
    expect(turns).toBe(1);
    expect(t.rows().map((r) => r.state)).toEqual(["answered"]);
    expect(t.heart.headTurnsUnderWay()).toBe(0);
  });

  it("records a turn that failed as failed", async () => {
    const t = chat();
    t.script.fail = (opts) => (opts.level === "planner" ? "the runtime broke" : undefined);
    await t.heart.chat(t.head.id, "plan the login page");
    expect(t.rows().map((r) => r.state)).toEqual(["failed"]);
  });
});

describe("a Head turn while an update that ends Head sessions waits (boros#1717)", () => {
  it("stores the user's message without a turn, and answers it after the restart", async () => {
    const t = chat();
    t.heart.holdHeadTurns(true);
    await t.heart.chat(t.head.id, "plan the login page");
    expect(t.heard.some((h) => h.includes("plan the login page"))).toBe(false);
    expect(t.rows().map((r) => r.state)).toEqual(["stored"]);
    expect(t.notes(t.heart)).toContain(STORED_NOTE);

    const next = t.restart();
    await next.recover();
    await next.idle();
    expect(t.heard.filter((h) => h.includes("plan the login page"))).toHaveLength(1);
    expect(t.rows().map((r) => r.state)).toEqual(["answered"]);
    expect(t.notes(next)).toContain(ANSWERING_STORED_NOTE);
    expect(t.answers(next)).toHaveLength(1);
  });

  it("starts no turn of the heart's either, and sends it after the restart", async () => {
    const t = chat();
    t.heart.holdHeadTurns(true);
    await t.heart.headTurn(t.head, "A card waits for a person.", "heart");
    expect(t.heard.some((h) => h.includes("A card waits"))).toBe(false);
    expect(t.rows().map((r) => [r.state, r.origin])).toEqual([["stored", "heart"]]);
    const next = t.restart();
    await next.recover();
    await next.idle();
    expect(t.heard.filter((h) => h.includes("A card waits for a person."))).toHaveLength(1);
    expect(t.rows().map((r) => r.state)).toEqual(["answered"]);
  });

  it("answers what it stored at once when the update does not restart after all", async () => {
    const t = chat();
    t.heart.holdHeadTurns(true);
    await t.heart.chat(t.head.id, "plan the login page");
    t.heart.holdHeadTurns(false);
    await t.heart.idle();
    expect(t.heard.filter((h) => h.includes("plan the login page"))).toHaveLength(1);
    expect(t.rows().map((r) => r.state)).toEqual(["answered"]);
    expect(t.notes(t.heart)).toContain(RELEASED_NOTE);
  });

  it("leaves a turn the update cut for the restart to take up again", async () => {
    const t = chat();
    t.script.fail = (opts, text) => {
      // The update ends the Head session under the turn.
      if (opts.level === "planner" && text.includes("plan the login page")) {
        t.heart.holdHeadTurns(true);
        return "the session ended";
      }
      return undefined;
    };
    await t.heart.chat(t.head.id, "plan the login page");
    expect(t.rows().map((r) => r.state)).toEqual(["running"]);
  });
});

describe("a user message whose turn did not finish, at boot (boros#1717)", () => {
  it("is marked interrupted and taken up again in the same chat, with its history, exactly once", async () => {
    const t = chat();
    await t.heart.chat(t.head.id, "my name is Ana");
    const id = t.cut("plan the login page");
    const next = t.restart();
    await next.recover();
    await next.idle();
    // The database marked it unanswered (interrupted) at boot; its reason stays through the take-up.
    expect(t.row(id)?.reason).toBe("boros restarted");
    const resumed = t.heard.filter((h) => h.includes("plan the login page"));
    expect(resumed).toHaveLength(1);
    expect(resumed[0]).toContain("boros restarted while you answered");
    expect(t.row(id)?.state).toBe("answered");
    // The same chat, seeded with its own history.
    const started = t.fake.sessions.filter((s) => s.instructions.includes("my name is Ana"));
    expect(started.length).toBeGreaterThan(0);
    // A second take-up finds it answered: nothing runs again.
    await next.resumeHeadMessage(id, []);
    await next.idle();
    expect(t.heard.filter((h) => h.includes("plan the login page"))).toHaveLength(1);
  });

  it("is not taken up again by a second boot once answered", async () => {
    const t = chat();
    t.cut("plan the login page");
    const second = t.restart();
    await second.recover();
    await second.idle();
    const third = new Heart({ ...second.d });
    stopHeart();
    replaceHeart(third);
    await third.recover();
    await third.idle();
    expect(t.heard.filter((h) => h.includes("plan the login page"))).toHaveLength(1);
  });

  /**
   * A boot whose kept supervisor still runs the chat's Head turn: carryOn awaits it, as recoverCards does with what
   * sessions.reattach() returned. Resolve the turn with `end`.
   */
  function reattached(t: ReturnType<typeof chat>, text: string) {
    const id = t.cut(text);
    let end: (result: TurnResult) => void = () => {};
    const turn = new Promise<TurnResult>((resolve) => {
      end = resolve;
    });
    const info = t.heart.sessions.get(t.head.id);
    if (!info) throw new Error("no head");
    t.heart.carryOn({ info, turn });
    t.heart.reclaimHeadMessages(new Set([t.head.id]));
    return {
      id,
      end: async (isError = false) => {
        end({ text: "answer", isError, costUsd: 0, tokens: 0 });
        await t.heart.idle();
      },
    };
  }

  it("stays running while the kept supervisor still runs its turn, and is answered when that turn ends", async () => {
    const t = chat();
    const r = reattached(t, "plan the login page");
    expect(t.row(r.id)?.state).toBe("running");
    // The update that ends Head sessions waits for it.
    expect(t.heart.headTurnsUnderWay()).toBe(1);
    await r.end();
    expect(t.row(r.id)?.state).toBe("answered");
    expect(t.heart.headTurnsUnderWay()).toBe(0);
  });

  it("is not taken up a second time when a hold ends while the kept supervisor still runs its turn", async () => {
    const t = chat();
    const r = reattached(t, "plan the login page");
    t.heart.holdHeadTurns(true);
    t.heart.holdHeadTurns(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(t.row(r.id)?.state).toBe("running");
    expect(t.heard.some((h) => h.includes("plan the login page"))).toBe(false);
    await r.end();
    await t.heart.idle();
    expect(t.row(r.id)?.state).toBe("answered");
    expect(t.heard.some((h) => h.includes("plan the login page"))).toBe(false);
  });

  it("settles only the message the kept turn answered, never a later one of the same chat", async () => {
    const t = chat();
    const r = reattached(t, "plan the login page");
    // A later message whose turn this process runs (still running when the kept turn ends).
    const later = t.heart.recordHeadMessage(t.head, "and the logout page", "user", "running");
    t.heart.headTurnStarted(later);
    await r.end();
    expect(t.row(r.id)?.state).toBe("answered");
    expect(t.row(later)?.state).toBe("running");
    t.heart.headTurnEnded(later);
  });

  it("is taken up again once when the kept turn fails", async () => {
    const t = chat();
    const r = reattached(t, "plan the login page");
    await r.end(true);
    await t.heart.idle();
    expect(t.heard.filter((h) => h.includes("plan the login page"))).toHaveLength(1);
    expect(t.row(r.id)?.state).toBe("answered");
  });

  it("ends failed, and says so, when it was cut again after its last take-up", async () => {
    const t = chat();
    const id = t.cut("plan the login page", "resumed");
    t.db.run("UPDATE head_messages SET attempts = ? WHERE id = ?", MAX_RESUMES, id);
    const next = t.restart();
    await next.recover();
    await next.idle();
    expect(t.row(id)?.state).toBe("failed");
    expect(t.heard.some((h) => h.includes("plan the login page"))).toBe(false);
    expect(t.notes(next).some((n) => n.includes("it was not answered. Send it again."))).toBe(true);
  });

  it("is taken up again when it was cut during an earlier take-up", async () => {
    const t = chat();
    const id = t.cut("plan the login page", "resumed");
    const next = t.restart();
    await next.recover();
    await next.idle();
    expect(t.row(id)?.state).toBe("answered");
    expect(t.row(id)?.attempts).toBe(2);
  });

  it("ends failed when its chat was archived meanwhile", async () => {
    const t = chat();
    const id = t.cut("plan the login page");
    t.heart.sessions.chats.archive(t.head.id);
    const next = t.restart();
    await next.recover();
    await next.idle();
    expect(t.row(id)?.state).toBe("failed");
    expect(t.heard.some((h) => h.includes("plan the login page"))).toBe(false);
  });
});

describe("an interrupted turn taken up again repeats no action (boros#1717)", () => {
  /** The action batch the cut turn's tool call opened, as the old process left it. */
  const openBatch = (t: ReturnType<typeof chat>) => {
    const batch = t.heart.openBatch("app", t.head.id, [{ action: follow }], false, true);
    const block = t.db.get<{ block: string }>("SELECT block FROM head_actions WHERE batch = ?", batch)?.block;
    return { batch, block: block ?? "" };
  };

  it("cut before any action: the Head answers the message, told nothing ran", async () => {
    const t = chat();
    const id = t.cut("plan the login page");
    const next = t.restart();
    await next.recover();
    await next.idle();
    const resumed = t.heard.filter((h) => h.includes("plan the login page"));
    expect(resumed).toHaveLength(1);
    expect(resumed[0]).toContain("None of your actions for it had started.");
    expect(t.logins()).toHaveLength(0);
    expect(t.row(id)?.state).toBe("answered");
  });

  it("cut during an action: the stored batch is finished first, without running it again, and its result told", async () => {
    const t = chat();
    const id = t.cut("plan the login page");
    const { batch, block } = openBatch(t);
    // The action ran and took effect, then the process ended before it recorded so: its row still says running.
    await t.heart.runBatch(batch);
    t.db.run(
      "UPDATE head_actions SET state = 'running', result = NULL, block = ? WHERE batch = ?",
      block,
      batch,
    );
    // Cut inside the action: the batch never recorded the card it made.
    t.db.run("UPDATE head_batches SET assigned = '[]' WHERE id = ?", batch);
    t.heart.liveBatches.delete(batch);
    expect(t.logins()).toHaveLength(1);

    const next = t.restart();
    await next.recover();
    await next.idle();
    expect(t.logins()).toHaveLength(1);
    const resumed = t.heard.filter((h) => h.includes("plan the login page"));
    expect(resumed).toHaveLength(1);
    expect(resumed[0]).toContain("do not send them again");
    expect(resumed[0]).toContain("it had taken effect before boros restarted");
    expect(
      t.db.get<{ settled: number }>("SELECT settled FROM head_batches WHERE id = ?", batch)?.settled,
    ).toBe(1);
    expect(t.row(id)?.state).toBe("answered");
  });

  it("cut during an action that had not taken effect: the batch runs it once, then the Head answers", async () => {
    const t = chat();
    const id = t.cut("plan the login page");
    const { batch } = openBatch(t);
    t.db.run("UPDATE head_actions SET state = 'running' WHERE batch = ?", batch);
    t.heart.liveBatches.delete(batch);
    const next = t.restart();
    await next.recover();
    await next.idle();
    expect(t.logins()).toHaveLength(1);
    expect(t.heard.filter((h) => h.includes("plan the login page"))).toHaveLength(1);
    expect(t.row(id)?.state).toBe("answered");
  });

  it("cut after the actions but before the answer: nothing runs again and the Head answers from the results", async () => {
    const t = chat();
    const id = t.cut("plan the login page");
    const { batch } = openBatch(t);
    await t.heart.runBatch(batch);
    t.heart.settleBatch(batch);
    expect(t.logins()).toHaveLength(1);

    const next = t.restart();
    await next.recover();
    await next.idle();
    expect(t.logins()).toHaveLength(1);
    const resumed = t.heard.filter((h) => h.includes("plan the login page"));
    expect(resumed).toHaveLength(1);
    expect(resumed[0]).toContain("Results of your actions");
    expect(resumed[0]).toContain("do not send them again");
    expect(resumed[0]).toContain("create_cards");
    expect(t.row(id)?.state).toBe("answered");
  });
});

describe("taking a message up again at boot does not wait for card recovery (boros#1717)", () => {
  /** A new heart whose card listing hangs until released: card recovery cannot end meanwhile. */
  function slowCards(next: Heart) {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = next.cards.bind(next);
    next.cards = async (project) => {
      await gate;
      return read(project);
    };
    return () => release();
  }

  it("tells the chat at once and answers a message whose batch needs no card before recovery ends", async () => {
    const t = chat();
    t.cut("plan the login page");
    const next = t.restart();
    const release = slowCards(next);
    const recovered = next.recover();
    await until(() => t.notes(next).includes(RESUMING_NOTE));
    await until(() => t.heard.some((h) => h.includes("plan the login page")));
    release();
    await recovered;
    await next.idle();
  });

  it("waits for card recovery before a batch that names a card", async () => {
    const t = chat();
    const project = t.heart.projects.get("app");
    await t.backend.createCard(
      project,
      Card.parse({ ...newCardFields("APP-1"), project: "app", status: "ready" }),
    );
    t.cut("cancel APP-1");
    const batch = t.heart.openBatch(
      "app",
      t.head.id,
      [{ action: { action: "cancel_card", card: "APP-1", reason: "not wanted" } }],
      false,
      true,
    );
    t.heart.liveBatches.delete(batch);
    const next = t.restart();
    const release = slowCards(next);
    const recovered = next.recover();
    await until(() => t.notes(next).includes(RESUMING_NOTE));
    await new Promise((r) => setTimeout(r, 300));
    expect(t.heard.some((h) => h.includes("cancel APP-1"))).toBe(false);
    release();
    await recovered;
    await next.idle();
    expect(t.heard.filter((h) => h.includes("cancel APP-1"))).toHaveLength(1);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("cancelled");
  });
});

function newCardFields(id: string) {
  return {
    id,
    title: `Card ${id}`,
    repo: "web",
    type: "feat",
    risk: "low",
    version: "v1",
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: ["src/**"],
    tokenBudget: 300000,
    acceptance: ["it works"],
    createdAt: "2026-12-08T00:00:00Z",
  };
}
