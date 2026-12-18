import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, replaceHeart, setup, stopHeart } from "../../test/heart-setup";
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
    expect(t.notes(head.id).filter((n) => n.startsWith("Paused: the runtime's weekly quota"))).toHaveLength(
      1,
    );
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

  it("names the reset time when no fallback is eligible, and answers once after the reset", async () => {
    const resetsAt = T0 + 2 * HOUR;
    const t = fallbackSetup(["claude-opus"], { resetsAt });
    const head = t.heart().head("app");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    const at = new Date(resetsAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    expect(t.notes(head.id).some((n) => n.startsWith("Paused:") && n.includes(`itself at ${at}`))).toBe(true);
    expect(t.heart().headPause(head.id)?.message).toBe("please plan the login page");

    await t.later(2 * HOUR + MARGIN + MINUTE);
    expect(t.said(head.id, "assistant", "claude answer")).toHaveLength(1);
    expect(t.heart().headPause(head.id)).toBeNull();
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

    expect(t.notes(head.id).some((n) => n.startsWith("Paused: the runtime's weekly quota"))).toBe(true);
    expect(t.heart().headPause(head.id)?.message).toBe("please plan the login page");

    await t.restart();
    await t.later(2 * HOUR + MARGIN + MINUTE);
    const resent = t.claude.messages.filter((m) => m.text.includes("quota stopped your last turn"));
    expect(resent).toHaveLength(1);
    expect(t.heart().headPauses()).toEqual([]);
  });
});
