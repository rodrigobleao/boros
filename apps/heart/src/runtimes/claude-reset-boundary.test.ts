import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { ClaudeStream, quotaRefusal } from "./claude";
import type { AgentEvent } from "./types";

const REFUSAL = "You've hit your 5-hour limit · resets 1:30pm (America/Fortaleza)";
/** 13:30 in Fortaleza (UTC-3) on 2026-12-12: the moment the session window resets. */
const RESET = Date.parse("2026-12-12T16:30:00Z");
const at = (offsetMs: number) => new Date(RESET + offsetMs);

/** An error result whose text is Claude's refusal, as the Agent SDK sends it. */
function refused(text: string): SDKMessage {
  return {
    type: "result",
    subtype: "success",
    is_error: true,
    result: text,
    duration_ms: 5,
    duration_api_ms: 5,
    num_turns: 1,
    session_id: "s",
    total_cost_usd: 0,
    usage: {},
    modelUsage: {},
    permission_denials: [],
    uuid: "u",
  } as unknown as SDKMessage;
}

function rateLimit(resetsAt: number): SDKMessage {
  return {
    type: "rate_limit_event",
    rate_limit_info: {
      status: "allowed",
      resetsAt: resetsAt / 1000,
      rateLimitType: "five_hour",
      utilization: 0.4,
    },
    session_id: "s",
    uuid: "u",
  } as unknown as SDKMessage;
}

const resetOf = (events: AgentEvent[]) =>
  events.flatMap((e) => (e.type === "rate_limit" && e.rejected ? [e.resetsAt] : []));

describe("a refusal at the moment the window resets (FIX-253)", () => {
  it("reads a reset clock time that passed within the grace minutes as now, never tomorrow", () => {
    const now = at(103_000); // 13:31:43
    expect(quotaRefusal(REFUSAL, now)?.resetsAt).toBe(now.toISOString());
  });

  it("reads the same clock time exactly at the reset as now", () => {
    expect(quotaRefusal(REFUSAL, at(0))?.resetsAt).toBe(at(0).toISOString());
  });

  it("follows the grace minutes it is given", () => {
    const now = at(20 * 60_000);
    expect(quotaRefusal(REFUSAL, now, { graceMinutes: 15 })?.resetsAt).toBeNull();
    expect(quotaRefusal(REFUSAL, now, { graceMinutes: 30 })?.resetsAt).toBe(now.toISOString());
  });

  it("reads a clock time within a window's length of the last known reset as now", () => {
    const now = at(2 * 3_600_000); // 15:30, long past the grace
    const lastResetAt = at(0).toISOString();
    expect(quotaRefusal(REFUSAL, now, { lastResetAt })?.resetsAt).toBe(now.toISOString());
  });

  it("reads a clock time just before midnight, seen just after it, as now", () => {
    const now = new Date("2026-12-13T03:05:00Z"); // 00:05 in Fortaleza
    const text = "You've hit your 5-hour limit · resets 11:55pm (America/Fortaleza)";
    expect(quotaRefusal(text, now)?.resetsAt).toBe(now.toISOString());
  });

  it("keeps a reset later today, and tomorrow's when it lies within the window", () => {
    expect(quotaRefusal(REFUSAL, at(-3_600_000))?.resetsAt).toBe(at(0).toISOString());
    const late = new Date("2026-12-13T02:00:00Z"); // 23:00 in Fortaleza
    const text = "You've hit your 5-hour limit · resets 3am (America/Fortaleza)";
    expect(quotaRefusal(text, late)?.resetsAt).toBe("2026-12-13T06:00:00.000Z");
  });

  it("treats a reset more than the window's length away as unknown", () => {
    const now = at(30 * 60_000); // 14:00: tomorrow's 1:30pm is 23.5 hours away
    expect(quotaRefusal(REFUSAL, now)?.resetsAt).toBeNull();
  });

  it("reads the stream's refusal against the grace setting and the last reset its events reported", () => {
    const clock = { at: RESET + 2 * 3_600_000 };
    const stream = new ClaudeStream({ graceMinutes: () => 15 }, () => clock.at);
    stream.translate(rateLimit(RESET));
    expect(resetOf(stream.translate(refused(REFUSAL)))).toEqual([new Date(clock.at).toISOString()]);
  });

  it("asks the stream's grace setting when the refusal comes", () => {
    const clock = { at: RESET + 20 * 60_000 };
    let grace = 15;
    const stream = new ClaudeStream({ graceMinutes: () => grace }, () => clock.at);
    expect(resetOf(stream.translate(refused(REFUSAL)))).toEqual([null]);
    grace = 30;
    expect(resetOf(stream.translate(refused(REFUSAL)))).toEqual([new Date(clock.at).toISOString()]);
  });
});
