import { afterEach, describe, expect, it } from "vitest";
import { newCard, replaceHeart, setup, stopHeart } from "../../test/heart-setup";
import { Heart } from "../heart";
import { FakeAdapter, type FakeScript } from "../runtimes/fake";

afterEach(stopHeart);

const T0 = Date.parse("2026-12-05T13:30:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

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
];

const createCard = `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;

/**
 * A heart on an injected clock whose head chain is `chain`, with fake runtimes registered under the claude, codex and
 * acp keys. Claude refuses the head's turns that `claudeRefuses` names for its weekly quota (until `resetsAt`); codex
 * answers with a card action unless `codexRefuses`; acp never passed the isolation test.
 */
function fallbackSetup(
  chain: string[],
  opts: {
    claudeRefuses?: (text: string) => boolean;
    codexRefuses?: boolean;
    replay?: boolean;
    resetsAt?: number;
  } = {},
) {
  let clock = T0;
  const resetsAt = opts.resetsAt ?? T0 + 6 * HOUR;
  const refuses = opts.claudeRefuses ?? ((text: string) => text.includes("please plan"));
  const weekly = (on: boolean, replay = false): FakeScript["quota"] =>
    on
      ? (o) =>
          o.level === "planner" && clock < resetsAt
            ? { resetsAt: new Date(resetsAt).toISOString(), window: "weekly", replay }
            : undefined
      : undefined;
  const claude = new FakeAdapter({
    clock: () => clock,
    respond: () => "claude answer",
    quota: (o, text, turn) => (refuses(text) ? weekly(true, opts.replay)?.(o, text, turn) : undefined),
  });
  const codex = new FakeAdapter({
    clock: () => clock,
    respond: () => `codex answer\n\n${createCard}`,
    quota: weekly(opts.codexRefuses === true),
  });
  const acp = new FakeAdapter({ clock: () => clock, respond: () => "acp answer" });
  const t = setup({ respond: () => "answer" }, undefined, { now: () => new Date(clock) });
  stopHeart();
  const build = () =>
    new Heart({
      ...t.heart.d,
      adapters: { fake: t.fake, claude, codex, acp },
      isolated: (runtime) => runtime !== "acp",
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
  const said = (id: string, role: string, text: string) =>
    heart.sessions.messages(id).filter((m) => m.role === role && m.text === text);
  return {
    ...t,
    claude,
    codex,
    acp,
    heart: () => heart,
    advance: (ms: number) => {
      clock += ms;
    },
    restart: () => {
      heart.stop();
      heart = build();
      replaceHeart(heart);
    },
    said,
    /** What the chat shows from boros (system messages). */
    notes: (id: string) =>
      heart.sessions
        .messages(id)
        .filter((m) => m.role === "system")
        .map((m) => m.text),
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
    expect(t.said(head.id, "assistant", `codex answer\n\n${createCard}`)).toHaveLength(1);
    expect([...t.backend.cards.keys()].filter((k) => k.startsWith("app/"))).toHaveLength(1);
    expect(t.heart().sessions.get(head.id)?.runtime).toBe("codex");
    expect(t.heart().headPause(head.id)).toBeNull();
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
    expect(t.said(head.id, "assistant", `codex answer\n\n${createCard}`)).toHaveLength(1);
  });

  it("skips a fallback whose runtime has not passed the isolation test", async () => {
    const t = fallbackSetup(["claude-opus", "acp-cheap", "codex-astra-high"]);
    const head = t.heart().head("app");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    expect(t.acp.sessions).toHaveLength(0);
    expect(t.codex.sessions.map((s) => s.model)).toEqual(["astra"]);
    expect(t.said(head.id, "assistant", `codex answer\n\n${createCard}`)).toHaveLength(1);
  });

  it("skips a fallback that is already out of quota", async () => {
    const t = fallbackSetup(["claude-opus", "claude-sonnet", "codex-astra-high"]);
    t.heart().sessions.cooldowns.rest("claude-sonnet", new Date(T0 + 2 * HOUR));
    const head = t.heart().head("app");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    expect(t.claude.sessions.map((s) => s.model)).toEqual(["opus"]);
    expect(t.codex.sessions.map((s) => s.model)).toEqual(["astra"]);
    expect(t.said(head.id, "assistant", `codex answer\n\n${createCard}`)).toHaveLength(1);
  });

  it("stops after each AI of the chain refused once and shows a wait message", async () => {
    const t = fallbackSetup(["claude-opus", "codex-astra-high"], { codexRefuses: true });
    const head = t.heart().head("app");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    expect(t.claude.messages).toHaveLength(1);
    expect(t.codex.messages).toHaveLength(1);
    expect(t.notes(head.id).filter((n) => n.startsWith("Paused: the runtime's weekly quota"))).toHaveLength(
      1,
    );
    expect(t.heart().headPause(head.id)?.message).toBe("please plan the login page");
    expect([...t.backend.cards.keys()]).toHaveLength(0);
  });

  it("names the reset time when no fallback is eligible, and answers once after the reset", async () => {
    const resetsAt = T0 + 2 * HOUR;
    const t = fallbackSetup(["claude-opus"], { resetsAt });
    const head = t.heart().head("app");
    await t.heart().chat(head.id, "please plan the login page");
    await t.heart().idle();

    const at = new Date(resetsAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    expect(t.notes(head.id).some((n) => n.startsWith("Paused:") && n.includes(at))).toBe(true);
    expect(t.heart().headPause(head.id)?.message).toBe("please plan the login page");

    t.advance(2 * HOUR + MINUTE);
    for (let i = 0; i < 2; i++) {
      await t.heart().tick();
      await t.heart().idle();
    }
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

    t.restart();
    t.advance(2 * HOUR + MINUTE);
    for (let i = 0; i < 2; i++) {
      await t.heart().tick();
      await t.heart().idle();
    }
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
    expect(t.said(head.id, "assistant", `codex answer\n\n${createCard}`)).toHaveLength(1);
    expect(
      t.notes(head.id).filter((n) => n.includes("continuing on astra, the next in the chain")),
    ).toHaveLength(1);
    expect([...t.backend.cards.keys()].filter((k) => k.startsWith("app/"))).toHaveLength(1);
  });
});
