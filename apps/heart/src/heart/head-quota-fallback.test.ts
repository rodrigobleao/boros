import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, replaceHeart, setup, stopHeart, until } from "../../test/heart-setup";
import { refusedWindows } from "../events/feast";
import { Heart } from "../heart";
import { FakeAdapter, type FakeScript } from "../runtimes/fake";

afterEach(stopHeart);

const T0 = Date.parse("2026-12-05T13:30:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The margin boros waits after a reset before it sends again, as in production. */
const MARGIN = MINUTE;

const caps = {
  toolUse: true,
  contextWindow: 200_000,
  reasoning: true,
  sandbox: true,
  web: true,
  resume: true,
};
/** AIs of the catalogue the head's chain may name, besides the defaults' claude-opus, claude-sonnet and claude-haiku. */
const AIS = [
  {
    id: "codex-astra-high",
    runtime: "codex" as const,
    model: "astra",
    effort: "high" as const,
    family: "openai",
    authKind: "subscription" as const,
    capabilities: caps,
  },
  {
    id: "acp-cheap",
    runtime: "acp" as const,
    model: "cheap",
    family: "opencode",
    authKind: "subscription" as const,
    capabilities: caps,
  },
  {
    id: "fake-backup",
    runtime: "fake" as const,
    model: "backup",
    family: "fakes",
    authKind: "local" as const,
    capabilities: caps,
  },
];

const createCard = `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
const CODEX_ANSWER = `codex answer\n\n${createCard}`;
/** The action tool call a head makes to create APP-1 mid-turn. */
const createCardCall = {
  tool: "boros_create_cards",
  input: { cards: [{ ...newCard("APP-1"), description: "Login page." }] },
};

interface Control {
  advance: (ms: number) => void;
  now: () => number;
}

/**
 * A heart on an injected clock whose head chain is `chain`, with fake runtimes registered under the claude, codex and
 * acp keys and the production retry margin. Claude refuses the head's turns that `claudeRefuses` names for its weekly
 * quota (until `resetsAt`); codex answers with a card action unless `codexRefuses`; acp never passed the isolation test.
 */
function fallbackSetup(
  chain: string[],
  opts: {
    claudeRefuses?: (text: string) => boolean;
    codexRefuses?: boolean;
    replay?: boolean;
    resetsAt?: number;
    afterTools?: boolean;
    claude?: (ctl: Control) => Partial<FakeScript>;
    codex?: (ctl: Control) => Partial<FakeScript>;
  } = {},
) {
  let clock = T0;
  const ctl: Control = {
    advance: (ms) => {
      clock += ms;
    },
    now: () => clock,
  };
  const resetsAt = opts.resetsAt ?? T0 + 6 * HOUR;
  const refuses = opts.claudeRefuses ?? ((text: string) => text.includes("please plan"));
  const weekly =
    (extra: { replay?: boolean; afterTools?: boolean } = {}): NonNullable<FakeScript["quota"]> =>
    (o) =>
      o.level === "planner" && clock < resetsAt
        ? { resetsAt: new Date(resetsAt).toISOString(), window: "weekly", ...extra }
        : undefined;
  const claude = new FakeAdapter({
    clock: () => clock,
    respond: () => "claude answer",
    quota: (o, text, turn) =>
      refuses(text) ? weekly({ replay: opts.replay, afterTools: opts.afterTools })(o, text, turn) : undefined,
    ...opts.claude?.(ctl),
  });
  const codex = new FakeAdapter({
    clock: () => clock,
    respond: () => CODEX_ANSWER,
    ...(opts.codexRefuses ? { quota: weekly() } : {}),
    ...opts.codex?.(ctl),
  });
  const acp = new FakeAdapter({ clock: () => clock, respond: () => "acp answer" });
  const t = setup({ respond: () => "answer", clock: () => clock }, undefined, { now: () => new Date(clock) });
  stopHeart();
  const build = () =>
    new Heart({
      ...t.heart.d,
      adapters: { fake: t.fake, claude, codex, acp },
      isolated: (runtime) => runtime !== "acp",
      quotaMarginMs: MARGIN,
    });
  let heart = build();
  replaceHeart(heart);
  const now = t.settings.get();
  t.settings.update({
    runtimes: { claude: { enabled: true }, codex: { enabled: true }, acp: { enabled: true } },
    ais: [...now.ais, ...AIS],
    routing: {
      matrix: {
        ...now.routing.matrix,
        head: { default: chain, low: null, medium: null, high: null, alternateFamily: false },
      },
    },
  });
  return {
    ...t,
    claude,
    codex,
    acp,
    heart: () => heart,
    advance: ctl.advance,
    /** A boros restart: a new heart on the same database, booted through its recovery as the real one is. */
    restart: async () => {
      heart.stop();
      heart = build();
      replaceHeart(heart);
      await heart.recover();
    },
    /** Let the clock pass `ms` and the heart send what waits. */
    later: async (ms: number) => {
      clock += ms;
      for (let i = 0; i < 2; i++) {
        await heart.tick();
        await heart.idle();
      }
    },
    said: (id: string, role: string, text: string) =>
      heart.sessions.messages(id).filter((m) => m.role === role && m.text === text),
    /** What the chat shows from boros (system messages). */
    notes: (id: string) =>
      heart.sessions
        .messages(id)
        .filter((m) => m.role === "system")
        .map((m) => m.text),
    cards: () => [...t.backend.cards.keys()].filter((k) => k.startsWith("app/")),
  };
}

describe("a head chat refused for quota moves to the next eligible runtime (boros#1285)", () => {
  it("continues on Codex Astra High with the chat's context and the pending request, answered once", async () => {
    const t = fallbackSetup(["claude-opus", "codex-astra-high"]);
    const head = t.heart().head("app");
    await t.heart().chat(head.id, "what is boros?");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    expect(t.claude.messages).toHaveLength(2);
    expect(t.codex.sessions).toHaveLength(1);
    const moved = t.codex.sessions[0];
    expect(moved?.model).toBe("astra");
    expect(moved?.effort).toBe("high");
    // The chat's context, without the pending request: that is the new head's first turn.
    expect(moved?.instructions).toContain("user: what is boros?");
    expect(moved?.instructions).toContain("assistant: claude answer");
    expect(moved?.instructions).not.toContain("user: please plan the login page");
    expect(t.codex.messages).toHaveLength(1);
    expect(t.codex.messages[0]?.text.endsWith("please plan the login page")).toBe(true);

    expect(t.said(head.id, "user", "please plan the login page")).toHaveLength(1);
    expect(t.said(head.id, "assistant", CODEX_ANSWER)).toHaveLength(1);
    expect(t.cards()).toHaveLength(1);
    expect(t.heart().sessions.get(head.id)?.runtime).toBe("codex");
    expect(t.heart().headPause(head.id)).toBeNull();
  });

  it("never runs again an action the refused turn already ran", async () => {
    const t = fallbackSetup(["claude-opus", "codex-astra-high"], {
      afterTools: true,
      claude: () => ({
        inspect: (_o, text) => (text.includes("please plan") ? [createCardCall] : undefined),
      }),
      codex: () => ({
        respond: () => "codex answer",
        inspect: (_o, text) => (text.includes("please plan") ? [createCardCall] : undefined),
      }),
    });
    const head = t.heart().head("app");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    expect(t.cards()).toHaveLength(1);
    expect(t.claude.inspections).toHaveLength(1);
    // The AI that carries the turn on is told what the first one already did, and a repeat is refused.
    expect(t.codex.messages[0]?.text).toContain("boros_create_cards");
    expect(t.codex.inspections[0]?.output).toContain("Not run again");
    expect(t.said(head.id, "assistant", "codex answer")).toHaveLength(1);
  });

  it("skips the model the chat was switched to by hand, which rests with every AI of that model", async () => {
    const t = fallbackSetup(["claude-haiku", "codex-astra-high"]);
    const head = t.heart().head("app");
    t.heart().switchModel(head.id, "claude", "fast");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    // The chain's first link, then the same model chosen by hand: never a third time.
    expect(t.claude.sessions.map((s) => s.model)).toEqual(["haiku", "haiku"]);
    expect(t.heart().sessions.cooldowns.cooling("claude-haiku")).toBe(true);
    expect(t.codex.sessions.map((s) => s.model)).toEqual(["astra"]);
    expect(t.said(head.id, "assistant", CODEX_ANSWER)).toHaveLength(1);
  });

  it("skips a fallback whose runtime has not passed the isolation test, and says so in the chat's log", async () => {
    const t = fallbackSetup(["claude-opus", "acp-cheap", "codex-astra-high"]);
    const head = t.heart().head("app");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    expect(t.acp.sessions).toHaveLength(0);
    expect(t.codex.sessions.map((s) => s.model)).toEqual(["astra"]);
    expect(t.said(head.id, "assistant", CODEX_ANSWER)).toHaveLength(1);
    const note = t.notes(head.id).find((n) => n.includes("continuing on astra"));
    expect(note).toContain("`acp-cheap` (acp has not passed the isolation test)");
    expect(note).toContain("`codex-astra-high` takes this");
  });

  it("skips a fallback that is already out of quota", async () => {
    const t = fallbackSetup(["claude-opus", "claude-sonnet", "codex-astra-high"]);
    t.heart().sessions.cooldowns.rest("claude-sonnet", new Date(T0 + 2 * HOUR));
    const head = t.heart().head("app");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    expect(t.claude.sessions.map((s) => s.model)).toEqual(["opus"]);
    expect(t.codex.sessions.map((s) => s.model)).toEqual(["astra"]);
    expect(t.said(head.id, "assistant", CODEX_ANSWER)).toHaveLength(1);
  });

  it("skips a fallback whose runtime's quota reading shows a used-up window", async () => {
    const t = fallbackSetup(["claude-opus", "codex-astra-high", "fake-backup"]);
    t.heart().usage.onRateLimit("codex", {
      type: "rate_limit",
      window: "weekly",
      windowMinutes: 7 * 24 * 60,
      utilization: 1,
      resetsAt: new Date(T0 + 3 * HOUR).toISOString(),
      rejected: false,
      source: "fake",
    });
    const head = t.heart().head("app");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    expect(t.codex.sessions).toHaveLength(0);
    expect(t.fake.sessions.map((s) => s.model)).toContain("backup");
    expect(t.said(head.id, "assistant", "answer")).toHaveLength(1);
  });

  it("skips another model of a runtime whose weekly window the refusal used up", async () => {
    const t = fallbackSetup(["claude-opus", "claude-sonnet", "codex-astra-high"]);
    const head = t.heart().head("app");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    expect(t.claude.sessions.map((s) => s.model)).toEqual(["opus"]);
    expect(t.codex.sessions.map((s) => s.model)).toEqual(["astra"]);
  });

  it("stops after each AI of the chain refused once and waits for the last runtime that refused", async () => {
    const t = fallbackSetup(["claude-opus", "codex-astra-high"], { codexRefuses: true });
    const head = t.heart().head("app");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    expect(t.claude.messages).toHaveLength(1);
    expect(t.codex.messages).toHaveLength(1);
    // The pause on the last AI that refused is that refusal's narration, never a chat message (boros#1600): the
    // chat holds only the chain's own log of the user's turn (boros#1285), one line per AI that refused.
    const notes = t.notes(head.id);
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatch(/^opus is out of its weekly quota: continuing on astra, the next in the chain/);
    expect(notes[1]).toMatch(
      /^astra is out of its weekly quota and no other AI of the chain can take this turn\./,
    );
    await t.heart().eventConsumers.idle();
    const refusals = t
      .heart()
      .narrator.list(null)
      .filter((n) => n.kind === "quota.refused");
    expect(refusals.find((n) => n.what === "The codex weekly quota refused work.")).toMatchObject({
      did: `boros pauses that work and resumes it after ${new Date(T0 + 6 * HOUR).toISOString()}.`,
    });
    const pause = t.heart().headPause(head.id);
    expect(pause?.message).toBe("please plan the login page");
    expect(pause?.runtime).toBe("codex");
    expect(t.heart().sessions.cooldowns.cooling("codex-astra-high")).toBe(true);
    expect(t.cards()).toHaveLength(0);
  });

  it("never tries an AI twice in a turn, even when its rest ends while the next one works", async () => {
    const resetsAt = T0 + HOUR;
    const t = fallbackSetup(["claude-opus", "codex-astra-high"], {
      resetsAt,
      // Codex refuses after the clock passed Claude's reset: Claude would be eligible again.
      codex: (ctl) => ({
        quota: () => {
          ctl.advance(2 * HOUR);
          return { resetsAt: new Date(ctl.now() + 5 * HOUR).toISOString(), window: "weekly" };
        },
      }),
      claude: (ctl) => ({
        quota: (_o, text) =>
          text.includes("please plan") && ctl.now() < resetsAt
            ? { resetsAt: new Date(resetsAt).toISOString(), window: "weekly" }
            : undefined,
      }),
    });
    const head = t.heart().head("app");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    expect(t.claude.messages).toHaveLength(1);
    expect(t.codex.messages).toHaveLength(1);
    expect(t.heart().headPause(head.id)?.runtime).toBe("codex");
  });

  it("narrates the quota pause and its reset when no fallback is eligible, posts neither in the Boros Head chat, and answers once after the reset", async () => {
    const resetsAt = T0 + 2 * HOUR;
    const t = fallbackSetup(["claude-opus"], { resetsAt });
    const head = t.heart().head("app");
    /** The quota narrations, once the narrator read the whole log. */
    const narrated = async () => {
      await t.heart().eventConsumers.idle();
      return t
        .heart()
        .narrator.list(null)
        .filter((n) => n.kind.startsWith("quota."));
    };
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    // The pause names its reset in the narration of the refusal (boros#314), not in the chat (boros#1600).
    expect(await narrated()).toMatchObject([
      {
        kind: "quota.refused",
        what: "The claude weekly quota refused work.",
        did: `boros pauses that work and resumes it after ${new Date(resetsAt).toISOString()}.`,
      },
    ]);
    // All boros says in the chat is the chain's log of the user's own turn (boros#1285): no AI can take it.
    const exhausted = /^opus is out of its weekly quota and no other AI of the chain can take this turn\./;
    expect(t.notes(head.id)).toEqual([expect.stringMatching(exhausted)]);
    expect(t.heart().headPause(head.id)?.message).toBe("please plan the login page");

    // The window resets: the first reading after it says so, and the heart sends what waited.
    t.advance(2 * HOUR + MARGIN + MINUTE);
    t.heart().usage.onRateLimit("claude", {
      type: "rate_limit",
      window: "weekly",
      windowMinutes: 7 * 24 * 60,
      utilization: 0.01,
      resetsAt: new Date(resetsAt + 7 * 24 * HOUR).toISOString(),
      rejected: false,
      source: "fake",
    });
    await t.later(0);
    expect(t.said(head.id, "assistant", "claude answer")).toHaveLength(1);
    expect(t.heart().headPause(head.id)).toBeNull();
    // The resumption is the reset's narration; the chat gains the turn boros sent again and its answer, no notice.
    expect((await narrated()).map((n) => n.what)).toContain("The claude weekly quota reset.");
    expect(t.notes(head.id)).toEqual([
      expect.stringMatching(exhausted),
      expect.stringMatching(/^The runtime's quota stopped your last turn: continue it where it stopped\./),
    ]);
  });

  it("narrates a pause with no reset time, the accepted retry that ends it and a later pause, posting none in the Boros Head chat", async () => {
    const refusing = { now: true };
    const t = fallbackSetup(["claude-opus"], {
      claude: () => ({
        quota: (o) =>
          o.level === "planner" && refusing.now ? { resetsAt: null, window: "weekly" } : undefined,
      }),
    });
    const minutes = t.settings.get().feast.quotaRetryMinutes;
    const head = t.heart().head("app");
    const narrated = async () => {
      await t.heart().eventConsumers.idle();
      return t
        .heart()
        .narrator.list(null)
        .filter((n) => n.kind.startsWith("quota."))
        .map((n) => `${n.what} ${n.did}`)
        .reverse();
    };
    const refusal = "The claude weekly quota refused work. boros pauses that work and tries again later.";
    const reset = "The claude weekly quota reset. boros resumes the work that waited for it.";
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();
    expect(await narrated()).toEqual([refusal]);
    expect(t.heart().headPause(head.id)?.message).toBe("please plan the login page");

    // The provider takes work again before any reset was named: the next try is accepted.
    refusing.now = false;
    await t.later(minutes * MINUTE + MINUTE);
    expect(t.said(head.id, "assistant", "claude answer")).toHaveLength(1);
    expect(t.heart().headPause(head.id)).toBeNull();
    expect(await narrated()).toEqual([refusal, reset]);

    // A later refusal of the same window is a new pause, narrated again.
    refusing.now = true;
    await t.heart().chat(head.id, "and the signup page");
    await t.heart().idle();
    expect(await narrated()).toEqual([refusal, reset, refusal]);
    // The chat holds the chain's log of the user's turns and the turn boros sent again: no pause or resume notice.
    const exhausted = /^opus is out of its weekly quota and no other AI of the chain can take this turn\./;
    expect(t.notes(head.id)).toEqual([
      expect.stringMatching(exhausted),
      expect.stringMatching(/^The runtime's quota stopped your last turn: continue it where it stopped\./),
      expect.stringMatching(exhausted),
    ]);
  });

  it("still tells a free chat when its own message is sent again", async () => {
    const resetsAt = T0 + 2 * HOUR;
    const t = fallbackSetup(["claude-opus"], { resetsAt });
    const head = t.heart().head("app");
    const free = t.heart().createChat("app");
    await t.heart().chat(free.id, "please plan the login page");
    await t.heart().idle();

    const at = new Date(resetsAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    const paused = t
      .notes(free.id)
      .filter((n) => n.startsWith("Paused: the runtime's weekly quota is used up."));
    expect(paused).toHaveLength(1);
    expect(paused[0]).toContain(`sends your message again by itself at ${at}`);
    expect(t.notes(head.id)).toEqual([]);
  });

  it("answers the waiting request once after the reset across a restart", async () => {
    const resetsAt = T0 + 2 * HOUR;
    const t = fallbackSetup(["claude-opus"], { resetsAt });
    const head = t.heart().head("app");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();
    expect(t.heart().headPause(head.id)?.message).toBe("please plan the login page");

    await t.restart();
    expect(t.heart().headPause(head.id)?.message).toBe("please plan the login page");
    await t.later(2 * HOUR + MARGIN + MINUTE);
    const resent = t.claude.messages.filter((m) => m.text.includes("quota stopped your last turn"));
    expect(resent).toHaveLength(1);
    expect(resent[0]?.text).toContain("please plan the login page");
    expect(t.said(head.id, "assistant", "claude answer")).toHaveLength(1);
    expect(t.heart().headPause(head.id)).toBeNull();
  });

  it("fails over and resends once when the same refusal is delivered twice", async () => {
    const t = fallbackSetup(["claude-opus", "codex-astra-high"], { replay: true });
    const head = t.heart().head("app");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    expect(t.codex.sessions).toHaveLength(1);
    expect(t.codex.messages).toHaveLength(1);
    expect(t.said(head.id, "user", "please plan the login page")).toHaveLength(1);
    expect(t.said(head.id, "assistant", CODEX_ANSWER)).toHaveLength(1);
    expect(
      t.notes(head.id).filter((n) => n.includes("continuing on astra, the next in the chain")),
    ).toHaveLength(1);
    expect(t.cards()).toHaveLength(1);
  });

  it("sends a message queued behind a replayed refusal to the new AI without resting it", async () => {
    const t = fallbackSetup(["claude-opus", "codex-astra-high"], {
      replay: true,
      codex: () => ({ respond: (_o, text) => `codex: ${text.slice(-6)}` }),
    });
    const head = t.heart().head("app");
    await Promise.all([
      t.heart().chat(head.id, "please plan step A"),
      t.heart().chat(head.id, "please plan step B"),
    ]);
    await t.heart().idle();

    expect(t.codex.sessions).toHaveLength(1);
    expect(t.codex.messages.map((m) => m.text.slice(-6)).sort()).toEqual(["step A", "step B"]);
    expect(t.heart().sessions.cooldowns.cooling("codex-astra-high")).toBe(false);
    expect(t.said(head.id, "assistant", "codex: step A")).toHaveLength(1);
    expect(t.said(head.id, "assistant", "codex: step B")).toHaveLength(1);
  });

  it("moves a card's chat to the next runtime too", async () => {
    const t = fallbackSetup(["claude-opus", "codex-astra-high"], {
      codex: () => ({ respond: () => "codex answer" }),
    });
    const project = t.heart().projects.get("app");
    await t.backend.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-05T00:00:00Z" }),
    );
    const { session } = await t.heart().openCardChat("app", "APP-1");
    await t.heart().chat(session.id, "please plan the card's tests");
    await t.heart().idle();

    expect(t.codex.sessions.map((s) => s.model)).toEqual(["astra"]);
    expect(t.said(session.id, "assistant", "codex answer")).toHaveLength(1);
  });

  it("keeps a chat's title when it moves to another AI", async () => {
    const t = fallbackSetup(["claude-opus", "codex-astra-high"]);
    const chat = t.heart().createChat("app");
    t.heart().renameChat(chat.id, "Login plans");
    await t.heart().chat(chat.id, "please plan the login page");
    await t.heart().idle();

    expect(t.codex.sessions).toHaveLength(1);
    expect(t.heart().sessions.get(chat.id)?.title).toBe("Login plans");
  });

  it("keeps the conversation the global head inherited when it moves to another AI", async () => {
    const t = fallbackSetup(["claude-opus", "codex-astra-high"]);
    const first = t.heart().head(null);
    await t.heart().chat(first.id, "what is boros?");
    const switched = t.heart().switchModel(first.id, "claude", "reasoning");
    await t.heart().chat(switched.id, "please plan the login page");
    await t.heart().idle();

    expect(t.codex.sessions).toHaveLength(1);
    expect(t.codex.sessions[0]?.instructions).toContain("user: what is boros?");
    expect(t.codex.sessions[0]?.instructions).toContain("assistant: claude answer");
  });

  it("pauses the global head when no fallback is left, and answers once after the reset", async () => {
    const resetsAt = T0 + 2 * HOUR;
    const t = fallbackSetup(["claude-opus"], { resetsAt });
    const head = t.heart().head(null);
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    expect(t.notes(head.id).some((n) => n.startsWith("Paused:"))).toBe(false);
    expect(t.heart().headPause(head.id)?.message).toBe("please plan the login page");

    await t.restart();
    await t.later(2 * HOUR + MARGIN + MINUTE);
    const resent = t.claude.messages.filter((m) => m.text.includes("quota stopped your last turn"));
    expect(resent).toHaveLength(1);
    expect(t.heart().headPauses()).toEqual([]);
  });
});

describe("a refused window's resumption in the event log (boros#1600; the table in docs/operations/settings.md)", () => {
  /** A Boros Head whose message waits on a weekly refusal that names no reset time, until `refusing.now` is false. */
  async function pausedHead(script: (refusing: { now: boolean }) => Partial<FakeScript> = () => ({})) {
    const refusing = { now: true };
    const t = fallbackSetup(["claude-opus"], {
      claude: () => ({
        quota: (o) =>
          o.level === "planner" && refusing.now ? { resetsAt: null, window: "weekly" } : undefined,
        ...script(refusing),
      }),
    });
    const head = t.heart().head("app");
    /** The quota events the log holds, oldest first. */
    const logged = () =>
      t.db
        .all<{ kind: string }>("SELECT kind FROM events WHERE kind LIKE 'quota.%' ORDER BY seq")
        .map((e) => e.kind);
    /** Their narrations, oldest first. */
    const narrated = async () => {
      await t.heart().eventConsumers.idle();
      return t
        .heart()
        .narrator.list(null)
        .filter((n) => n.kind.startsWith("quota."))
        .map((n) => n.what)
        .reverse();
    };
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();
    expect(logged()).toEqual(["quota.refused"]);
    const since = new Date(t.heart().headPause(head.id)?.since ?? Number.NaN);
    const retry = t.settings.get().feast.quotaRetryMinutes * MINUTE + MINUTE;
    return { ...t, head, refusing, logged, narrated, since, retry };
  }

  it("narrates the accepted retry of a pause the previous heart left, and posts nothing in the Boros Head chat", async () => {
    const t = await pausedHead();
    await t.restart();
    expect(t.heart().headPause(t.head.id)?.message).toBe("please plan the login page");

    // The first try of the new heart is accepted, with no quota reading in between.
    t.refusing.now = false;
    await t.later(t.retry);
    expect(t.said(t.head.id, "assistant", "claude answer")).toHaveLength(1);
    expect(t.heart().headPause(t.head.id)).toBeNull();
    expect(t.logged()).toEqual(["quota.refused", "quota.reset"]);
    expect(await t.narrated()).toEqual([
      "The claude weekly quota refused work.",
      "The claude weekly quota reset.",
    ]);
    expect(t.notes(t.head.id).filter((n) => /^(Paused|Resumed)/.test(n))).toEqual([]);
  });

  it("records one reset when several paused turns are accepted after the same refusal (duplicate)", async () => {
    const t = await pausedHead();
    t.heart().quotaRestored("claude", "weekly", t.since);
    t.heart().quotaRestored("claude", "weekly", t.since);
    expect(t.logged()).toEqual(["quota.refused", "quota.reset"]);
  });

  it("narrates the end of a pause whose refusal event was pruned, once, and posts nothing in the Boros Head chat", async () => {
    const t = await pausedHead();
    // System-event pruning removes the refusal while the pause is still active.
    t.db.run("DELETE FROM events WHERE kind = 'quota.refused'");
    expect(t.logged()).toEqual([]);
    t.heart().quotaRestored("claude", "weekly", t.since);
    t.heart().quotaRestored("claude", "weekly", t.since);
    expect(t.logged()).toEqual(["quota.reset"]);
    expect(await t.narrated()).toContain("The claude weekly quota reset.");
    expect(t.notes(t.head.id).filter((n) => /^(Paused|Resumed)/.test(n))).toEqual([]);
  });

  it("keeps the pause open after a refusal with the same reset time, so a pruned first event does not end the narration", async () => {
    const t = await pausedHead();
    // A retry refused again against the same reset adds no event; the original one is then pruned.
    t.heart().usage.onRateLimit("claude", {
      type: "rate_limit",
      window: "weekly",
      windowMinutes: null,
      rejected: true,
      resetsAt: null,
      utilization: null,
      source: "test",
    });
    t.db.run("DELETE FROM events WHERE kind = 'quota.refused'");
    t.heart().quotaRestored("claude", "weekly", t.since);
    expect(t.logged()).toEqual(["quota.reset"]);
  });

  it("records no reset for an accepted turn that arrives after the window's reset was recorded (late)", async () => {
    const resetsAt = T0 + 2 * HOUR;
    const t = fallbackSetup(["claude-opus"], { resetsAt });
    const head = t.heart().head("app");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();
    const since = new Date(t.heart().headPause(head.id)?.since ?? Number.NaN);
    await t.later(2 * HOUR + MARGIN + MINUTE);
    const kinds = () =>
      t.db
        .all<{ kind: string }>("SELECT kind FROM events WHERE kind LIKE 'quota.%' ORDER BY seq")
        .map((e) => e.kind);
    expect(kinds()).toEqual(["quota.refused", "quota.reset"]);

    // Another turn paused on the same refusal is accepted only now: the window is clear already.
    t.heart().quotaRestored("claude", "weekly", since);
    expect(kinds()).toEqual(["quota.refused", "quota.reset"]);
  });

  it("records no reset for an accepted turn on a window that was never refused", async () => {
    const t = await pausedHead();
    // Claude's session window, as the tracker is told of one window, and a runtime the log holds no refusal of.
    t.heart().usage.restored("claude", "session", t.since);
    t.heart().quotaRestored("codex", "weekly", t.since);
    t.heart().quotaRestored("codex", null, t.since);
    expect(t.logged()).toEqual(["quota.refused"]);
  });

  it("records a refusal that follows an accepted retry again, so the log ends on the provider's last answer (late)", async () => {
    const t = await pausedHead();
    // A turn that started before a newer refusal ends accepted after it: the reset is recorded, the work that waits
    // tries again at once, and the refusal it meets is a new one in the log.
    t.heart().quotaRestored("claude", "weekly", t.since);
    expect(t.logged()).toEqual(["quota.refused", "quota.reset"]);
    await t.later(0);
    expect(t.logged()).toEqual(["quota.refused", "quota.reset", "quota.refused"]);
    expect(t.heart().headPause(t.head.id)?.message).toBe("please plan the login page");
  });

  it("keeps the pause and records no reset when the retry fails for another reason (failed)", async () => {
    const down = { now: false };
    const t = await pausedHead((refusing) => ({
      unavailable: () => (down.now && !refusing.now ? "unreachable" : undefined),
    }));
    t.refusing.now = false;
    down.now = true;
    await t.later(t.retry);
    expect(t.heart().headPause(t.head.id)?.message).toBe("please plan the login page");
    expect(t.logged()).toEqual(["quota.refused"]);

    // The next try is accepted: only then is the refusal over.
    down.now = false;
    await t.later(t.retry);
    expect(t.heart().headPause(t.head.id)).toBeNull();
    expect(t.logged()).toEqual(["quota.refused", "quota.reset"]);
  });

  it("records the change of limits and then the reset when the accepted turn shows the limits changed, so the resumption is narrated", async () => {
    const t = await pausedHead();
    // A reading from before the pause still says the window is used up, and has not expired.
    t.heart().usage.onRateLimit("claude", {
      type: "rate_limit",
      window: "weekly",
      utilization: 1,
      resetsAt: new Date(T0 + 24 * HOUR).toISOString(),
      windowMinutes: 7 * 24 * 60,
      rejected: false,
      source: "fake",
    });
    t.advance(MINUTE);
    // The provider takes work again: the head's own message, woken with the window, is answered too.
    t.refusing.now = false;
    t.heart().quotaRestored("claude", "weekly", new Date(T0 + MINUTE));
    expect(t.logged()).toEqual(["quota.refused", "quota.limits_changed", "quota.reset"]);
    expect(await t.narrated()).toEqual([
      "The claude weekly quota refused work.",
      "The limits of claude changed.",
      "The claude weekly quota reset.",
    ]);
    // A second turn accepted after it is a duplicate: the window is clear.
    t.heart().quotaRestored("claude", "weekly", new Date(T0 + MINUTE));
    expect(t.logged()).toEqual(["quota.refused", "quota.limits_changed", "quota.reset"]);
  });

  it("keeps a refusal open through a change of limits the retry reports before its answer, and narrates the resumption", async () => {
    const t = await pausedHead();
    const reading = {
      type: "rate_limit" as const,
      window: "weekly" as const,
      resetsAt: new Date(T0 + 24 * HOUR).toISOString(),
      windowMinutes: 7 * 24 * 60,
      rejected: false,
      source: "fake",
    };
    t.heart().usage.onRateLimit("claude", { ...reading, utilization: 1 });
    t.advance(MINUTE);
    // The retry's own reading comes before its answer and shows less use without a reset: the limits changed.
    t.heart().usage.onRateLimit("claude", { ...reading, utilization: 0.2 });
    expect(t.logged()).toEqual(["quota.refused", "quota.limits_changed"]);

    // Its answer follows: the work resumed, and the log says so.
    t.refusing.now = false;
    t.heart().quotaRestored("claude", "weekly", t.since);
    expect(t.logged()).toEqual(["quota.refused", "quota.limits_changed", "quota.reset"]);
    expect(await t.narrated()).toEqual([
      "The claude weekly quota refused work.",
      "The limits of claude changed.",
      "The claude weekly quota reset.",
    ]);
    t.heart().quotaRestored("claude", "weekly", t.since);
    expect(t.logged()).toEqual(["quota.refused", "quota.limits_changed", "quota.reset"]);
  });

  it("records the reset at the next accepted turn when it could not be stored after a stored change of limits", async () => {
    const t = await pausedHead();
    t.heart().usage.onRateLimit("claude", {
      type: "rate_limit",
      window: "weekly",
      utilization: 1,
      resetsAt: new Date(T0 + 24 * HOUR).toISOString(),
      windowMinutes: 7 * 24 * 60,
      rejected: false,
      source: "fake",
    });
    t.advance(MINUTE);
    // The log takes the change of limits and then fails once, on the reset.
    const log = t.heart().events;
    const append = log.append.bind(log);
    let failing = true;
    Object.assign(log, {
      append: (...args: Parameters<typeof append>) => {
        if (failing && args[0].kind === "quota.reset") {
          failing = false;
          throw new Error("disk full");
        }
        return append(...args);
      },
    });
    t.heart().quotaRestored("claude", "weekly", new Date(T0 + MINUTE));
    expect(failing).toBe(false);
    expect(t.logged()).toEqual(["quota.refused", "quota.limits_changed"]);

    // The window is still refused in the log: the next turn the runtime takes records the reset.
    t.heart().quotaRestored("claude", "weekly", new Date(T0 + MINUTE));
    expect(t.logged()).toEqual(["quota.refused", "quota.limits_changed", "quota.reset"]);
  });

  it("records no reset for the retry that follows a refusal right after a reset, until the runtime accepts it", async () => {
    const t = fallbackSetup(["claude-opus"]);
    const logged = () =>
      t.db
        .all<{ kind: string }>("SELECT kind FROM events WHERE kind LIKE 'quota.%' ORDER BY seq")
        .map((e) => e.kind);
    const reading = {
      type: "rate_limit" as const,
      window: "session" as const,
      windowMinutes: 300,
      source: "fake",
    };
    const usage = t.heart().usage;
    const first = new Date(T0 + HOUR).toISOString();
    const next = new Date(T0 + 6 * HOUR).toISOString();
    usage.onRateLimit("claude", { ...reading, utilization: 0.9, resetsAt: first, rejected: false });
    // A reading of the next window: the reset, announced and recorded.
    usage.onRateLimit("claude", { ...reading, utilization: 0, resetsAt: next, rejected: false });
    expect(logged()).toEqual(["quota.reset"]);
    // A refusal right after it (FIX-253): boros tries again a minute later.
    usage.onRateLimit("claude", { ...reading, utilization: 1, resetsAt: next, rejected: true });
    expect(logged()).toEqual(["quota.reset", "quota.refused"]);

    // The retry is due: what waits is woken, and nothing says the refusal ended.
    t.advance(2 * MINUTE);
    usage.checkResets();
    expect(logged()).toEqual(["quota.reset", "quota.refused"]);
    // A retry refused again adds nothing either.
    usage.onRateLimit("claude", { ...reading, utilization: 1, resetsAt: next, rejected: true });
    expect(logged()).toEqual(["quota.reset", "quota.refused"]);

    // The runtime takes the retry: only now is the refusal over.
    t.heart().quotaRestored("claude", "session", new Date(T0));
    expect(logged()).toEqual(["quota.reset", "quota.refused", "quota.reset"]);
  });

  it("records a reset when the reset time passes only for a window boros made a call on, refused or clear, and when a reading shows it", async () => {
    const t = fallbackSetup(["claude-opus"]);
    const logged = (window: string) =>
      t.db
        .all<{ kind: string }>(
          "SELECT kind FROM events WHERE kind LIKE 'quota.%' AND json_extract(data, '$.window') = ? ORDER BY seq",
          window,
        )
        .map((e) => e.kind);
    const usage = t.heart().usage;
    const reading = { type: "rate_limit" as const, source: "fake" };
    const session = { ...reading, window: "session" as const, windowMinutes: 300 };
    const weekly = { ...reading, window: "weekly" as const, windowMinutes: 7 * 1440 };
    const called = (at: number) =>
      t.db.run(
        `INSERT INTO llm_calls (semconv_version, at, provider, runtime, request_model, input_tokens, output_tokens,
           cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens, web_search_requests,
           session_id, phase, attempt, source, price_table_version)
         VALUES ('v', ?, 'p', 'claude', 'm', 1, 1, 0, 0, 0, 0, 's', 'review', 1, 'call', 'v')`,
        new Date(at).toISOString(),
      );
    // The session window is refused and the weekly one is clear; both name a reset an hour ahead.
    const first = new Date(T0 + HOUR).toISOString();
    usage.onRateLimit("claude", { ...session, utilization: 1, resetsAt: first, rejected: true });
    usage.onRateLimit("claude", { ...weekly, utilization: 0.5, resetsAt: first, rejected: false });
    expect(logged("session")).toEqual(["quota.refused"]);
    expect(logged("weekly")).toEqual([]);

    // The reset time passes with no call of boros on the runtime in either window: the clock alone records nothing.
    t.advance(HOUR + MINUTE);
    usage.checkResets();
    expect(logged("session")).toEqual(["quota.refused"]);
    expect(logged("weekly")).toEqual([]);
    expect(refusedWindows(t.db, "claude")).toEqual(["session"]);

    // The refused window stays refused until a turn the runtime takes ends it.
    t.heart().quotaRestored("claude", "session", new Date(T0));
    expect(logged("session")).toEqual(["quota.refused", "quota.reset"]);

    // With a call of boros in the window, the passed reset time is recorded for a refused and for a clear window.
    const base = T0 + HOUR + MINUTE;
    const next = new Date(base + HOUR).toISOString();
    usage.onRateLimit("claude", { ...session, utilization: 1, resetsAt: next, rejected: true });
    // A reading of the next weekly window shows the reset by itself, with no call needed.
    usage.onRateLimit("claude", { ...weekly, utilization: 0.5, resetsAt: next, rejected: false });
    expect(logged("session")).toEqual(["quota.refused", "quota.reset", "quota.refused"]);
    expect(logged("weekly")).toEqual(["quota.reset"]);
    called(base);
    t.advance(HOUR + MINUTE);
    usage.checkResets();
    expect(logged("session")).toEqual(["quota.refused", "quota.reset", "quota.refused", "quota.reset"]);
    expect(logged("weekly")).toEqual(["quota.reset", "quota.reset"]);
    expect(refusedWindows(t.db, "claude")).toEqual([]);
  });

  it("ends every refused window of the runtime that took the turn, whichever refusal the work waited on, and no other runtime's", async () => {
    const t = fallbackSetup(["claude-opus"]);
    const logged = (runtime: string) =>
      t.db
        .all<{ kind: string; data: string }>(
          "SELECT kind, data FROM events WHERE kind LIKE 'quota.%' ORDER BY seq",
        )
        .map((e) => ({ kind: e.kind, ...(JSON.parse(e.data) as { runtime: string; window: string }) }))
        .filter((e) => e.runtime === runtime)
        .map((e) => `${e.kind} ${e.window}`);
    const refusal = { type: "rate_limit" as const, utilization: 1, resetsAt: null, windowMinutes: null };
    const refuse = (runtime: "claude" | "codex", window: "session" | "weekly") =>
      t.heart().usage.onRateLimit(runtime, { ...refusal, window, rejected: true, source: "fake" });
    // Claude refused its session window, then Codex its weekly one: the work waits on Codex's weekly refusal.
    refuse("claude", "session");
    refuse("codex", "weekly");

    // Claude takes the retry. A caller that still holds the refusal's window names Codex's (the card runner does).
    t.heart().quotaRestored("claude", "weekly", new Date(T0));
    expect(logged("claude")).toEqual(["quota.refused session", "quota.reset session"]);
    expect(logged("codex")).toEqual(["quota.refused weekly"]);

    // Both windows of one runtime refused, and a turn that waited on neither (a fallback answered it): both end.
    refuse("claude", "session");
    refuse("claude", "weekly");
    t.heart().quotaRestored("claude", null, new Date(T0));
    expect(logged("claude").slice(2).sort()).toEqual([
      "quota.refused session",
      "quota.refused weekly",
      "quota.reset session",
      "quota.reset weekly",
    ]);
    expect(logged("codex")).toEqual(["quota.refused weekly"]);
  });

  it("ends a refusal only the log holds: one an earlier release recorded, or whose reset could not be stored", async () => {
    const t = fallbackSetup(["claude-opus"]);
    const logged = () =>
      t.db
        .all<{ kind: string; data: string }>(
          "SELECT kind, data FROM events WHERE kind LIKE 'quota.%' ORDER BY seq",
        )
        .map((e) => `${e.kind} ${(JSON.parse(e.data) as { runtime: string }).runtime}`);
    // The refusal is in the log and nowhere else: this heart never saw it, and no mark beside the log names it.
    t.heart().systemEvents.record({
      kind: "quota.refused",
      project: "",
      card: null,
      actor: "heart",
      data: { runtime: "claude", window: "session", resetsAt: null },
    });
    expect(t.db.all("SELECT key FROM kv WHERE key LIKE 'quota.open.%'")).toEqual([]);

    t.heart().quotaRestored("claude", "session", new Date(T0));
    expect(logged()).toEqual(["quota.refused claude", "quota.reset claude"]);
    t.heart().quotaRestored("claude", "session", new Date(T0));
    expect(logged()).toEqual(["quota.refused claude", "quota.reset claude"]);
  });

  it("records no reset for the runtime that refused the retry again when another AI of the chain answers it", async () => {
    // Claude's session window resets ten minutes in; Codex refuses every turn of the head for its weekly one.
    const claudeResets = T0 + 10 * MINUTE;
    const t = fallbackSetup(["claude-opus", "codex-astra-high"], {
      claude: (ctl) => ({
        quota: (o) =>
          o.level === "planner" && ctl.now() < claudeResets
            ? { resetsAt: new Date(claudeResets).toISOString(), window: "session" }
            : undefined,
      }),
      codex: () => ({
        quota: (o) =>
          o.level === "planner"
            ? { resetsAt: new Date(T0 + 5 * HOUR).toISOString(), window: "weekly" }
            : undefined,
      }),
    });
    const head = t.heart().head("app");
    const logged = (runtime: string) =>
      t.db
        .all<{ kind: string; data: string }>(
          "SELECT kind, data FROM events WHERE kind LIKE 'quota.%' ORDER BY seq",
        )
        .filter((e) => (JSON.parse(e.data) as { runtime: string }).runtime === runtime)
        .map((e) => e.kind);
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();
    // Both refused: the chat waits on Codex, the last one that refused.
    expect(t.heart().headPause(head.id)?.runtime).toBe("codex");
    expect(logged("codex")).toEqual(["quota.refused"]);
    expect(logged("claude")).toEqual(["quota.refused"]);

    // The next try: Codex refuses again, and Claude, whose window reset meanwhile, answers.
    await t.later(t.settings.get().feast.quotaRetryMinutes * MINUTE + MINUTE);
    expect(t.said(head.id, "assistant", "claude answer")).toHaveLength(1);
    expect(t.heart().headPause(head.id)).toBeNull();
    expect(t.heart().sessions.get(head.id)?.runtime).toBe("claude");
    // Codex's last answer was a refusal: its window stays refused in the log. Claude's is over, though the chat
    // waited on Codex's weekly refusal and Claude's own was of its session window.
    expect(logged("codex")).toEqual(["quota.refused"]);
    expect(logged("claude")).toEqual(["quota.refused", "quota.reset"]);
    await t.heart().eventConsumers.idle();
    const resets = t
      .heart()
      .narrator.list(null)
      .filter((n) => n.kind === "quota.reset")
      .map((n) => n.what);
    expect(resets).toEqual(["The claude session quota reset."]);
  });

  it("records the reset for the runtime whose judge answered, while another judge runs on another runtime", async () => {
    const isJudge = (opts: { instructions: string }) => opts.instructions.includes("You are the boros judge");
    const answers = [
      {
        id: "db",
        verdict: "decide",
        choice: "Postgres",
        rationale: "simplest",
        confidence: "high",
        reversalCost: "low",
        door: "two-way",
      },
    ];
    const verdict = `\`\`\`boros-judgement\n${JSON.stringify({ answers })}\n\`\`\``;
    const questions = [{ id: "db", text: "Which database?", options: ["SQLite", "Postgres"] }];
    let refusals = 1;
    let meanwhile: (() => void) | null = null;
    // The fake runtime refuses the judge once; while its next try answers, another judge is asked on Codex.
    const t = setup({
      quota: (opts) => (isJudge(opts) && refusals-- > 0 ? { resetsAt: null } : undefined),
      respond: (opts) => {
        if (!isJudge(opts)) return "ok";
        meanwhile?.();
        return verdict;
      },
    });
    const codex = new FakeAdapter({ respond: () => verdict });
    stopHeart();
    const heart = new Heart({ ...t.heart.d, adapters: { fake: t.fake, codex }, isolated: () => true });
    replaceHeart(heart);
    const astra = t.settings
      .get()
      .ais.slice(0, 1)
      .map((a) => ({ ...a, ...AIS[0] }));
    const routed = t.settings.get().routing.matrix;
    t.settings.update({
      feast: { quotaRetryMinutes: 0.01 },
      runtimes: { codex: { enabled: true } },
      ais: [...t.settings.get().ais, ...astra],
    });
    const project = heart.projects.get("app");
    if (!project) throw new Error("no project");
    const head = heart.head("app");
    heart.setChatMode(head.id, "autonomous");
    const logged = () =>
      t.db
        .all<{ kind: string; data: string }>(
          "SELECT kind, data FROM events WHERE kind LIKE 'quota.%' ORDER BY seq",
        )
        .map((e) => `${e.kind} ${(JSON.parse(e.data) as { runtime: string }).runtime}`);
    let other: Promise<unknown> | null = null;
    const first = heart.judgeHead(project, head.id, questions);
    await until(() => heart.judgeWaits.size > 0);
    expect(logged()).toEqual(["quota.refused fake"]);
    meanwhile = () => {
      meanwhile = null;
      const judge = {
        default: ["codex-astra-high"],
        low: null,
        medium: null,
        high: null,
        alternateFamily: false,
      };
      t.settings.update({ routing: { matrix: { ...routed, judge } } });
      other = heart.judgeHead(project, head.id, questions);
      t.settings.update({ routing: { matrix: routed } });
    };
    expect(await first).toEqual([expect.objectContaining({ verdict: "decide" })]);
    await other;
    expect(codex.sessions).toHaveLength(1);
    // The fake runtime took the try that waited: its refusal is over, whatever Codex answered meanwhile.
    expect(logged()).toEqual(["quota.refused fake", "quota.reset fake"]);
  });
});
