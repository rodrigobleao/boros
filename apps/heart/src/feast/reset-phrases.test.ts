import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import {
  PHRASE_MEMORY,
  pickPhrase,
  ResetPhrases,
  resetBody,
  SESSION_PHRASES,
  WEEKLY_PHRASES,
} from "./reset-phrases";

describe("the reset phrase lists", () => {
  it("hold the 80 session and 20 weekly phrases of the card, each once", () => {
    expect(SESSION_PHRASES).toHaveLength(80);
    expect(new Set(SESSION_PHRASES).size).toBe(80);
    expect(WEEKLY_PHRASES).toHaveLength(20);
    expect(new Set(WEEKLY_PHRASES).size).toBe(20);
    expect(SESSION_PHRASES[0]).toBe("Boros is… hungry.");
    expect(SESSION_PHRASES).toContain("Feed me. Feed me cards.");
    expect(SESSION_PHRASES[79]).toBe("Rise and shine. Mostly rise.");
    expect(WEEKLY_PHRASES[0]).toBe("The week has died. Long live the week.");
    expect(WEEKLY_PHRASES[19]).toBe("Run. Or feed it. There is no third option.");
  });

  it("name no source in parentheses in any phrase", () => {
    for (const phrase of [...SESSION_PHRASES, ...WEEKLY_PHRASES]) {
      expect(phrase).not.toMatch(/\(.*\)/);
    }
  });
});

describe("picking a phrase", () => {
  it("takes session resets only from the session phrases and weekly ones only from the weekly phrases", () => {
    for (let i = 0; i < 100; i++) {
      const r = i / 100;
      expect(SESSION_PHRASES).toContain(pickPhrase("session", [], () => r));
      expect(WEEKLY_PHRASES).toContain(pickPhrase("weekly", [], () => r));
    }
  });

  it("never chooses one of the last 10 phrases used, across a heart restart", () => {
    const db = new Db(":memory:");
    // Always the first phrase still allowed: without the memory it would repeat at once.
    const first = new ResetPhrases(db, () => 0);
    const used = Array.from({ length: PHRASE_MEMORY }, () => first.next("weekly"));
    expect(new Set(used).size).toBe(PHRASE_MEMORY);
    const restarted = new ResetPhrases(db, () => 0);
    expect(restarted.recent()).toEqual(used);
    const next = restarted.next("weekly");
    expect(used).not.toContain(next);
    expect(WEEKLY_PHRASES).toContain(next);
    // The oldest phrase leaves the memory and may come back.
    expect(restarted.recent()).toEqual([...used.slice(1), next]);
  });
});

describe("the reset body", () => {
  it("names the runtime and the window", () => {
    expect(resetBody("claude", "5-hour")).toBe("Claude's 5-hour window reset.");
    expect(resetBody("codex", "weekly")).toBe("Codex's weekly window reset.");
  });
});
