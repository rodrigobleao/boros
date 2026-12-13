import { describe, expect, it } from "vitest";
import { ClaudeStream, quotaRefusal, rateLimitEvent } from "./claude";

describe("Claude quota refusals", () => {
  // 13:57 in Fortaleza (UTC-3) on 2026-12-04.
  const now = new Date("2026-12-04T16:57:00Z");

  it("reads the window and the reset time in the zone the message names", () => {
    expect(quotaRefusal("You've hit your 5-hour limit · resets 4:50pm (America/Fortaleza)", now)).toEqual({
      window: "session",
      resetsAt: "2026-12-04T19:50:00.000Z",
    });
  });

  it("never rolls a session reset that passed hours ago over to tomorrow: more than a window away is unknown", () => {
    // Tomorrow's 9am is 19 hours away, longer than the 5-hour window can last (FIX-253).
    expect(
      quotaRefusal("You've hit your 5-hour limit · resets 9am (America/Fortaleza)", now)?.resetsAt,
    ).toBeNull();
  });

  it("knows the weekly window, even without a reset time it can read", () => {
    expect(quotaRefusal("You've hit your weekly limit · resets Dec 10", now)).toEqual({
      window: "weekly",
      resetsAt: null,
    });
  });

  it("ignores text that merely contains the refusal", () => {
    expect(quotaRefusal("The agent said: You've hit your 5-hour limit · resets 4:50pm", now)).toBeNull();
    expect(quotaRefusal(`You've hit your 5-hour limit\n${"x".repeat(300)}`, now)).toBeNull();
  });

  it("ignores anything else", () => {
    expect(quotaRefusal("Implemented the card. Tests pass.", now)).toBeNull();
    expect(quotaRefusal("error: error_during_execution", now)).toBeNull();
  });
});

describe("Claude rate limit events", () => {
  // As recorded from the Agent SDK: `utilization` is a fraction; older CLIs sent a percentage.
  const fraction = {
    status: "allowed_warning",
    resetsAt: 1_796_400_000,
    rateLimitType: "five_hour",
    utilization: 0.42,
  } as const;
  const percentage = {
    status: "allowed",
    resetsAt: 1_796_900_000,
    rateLimitType: "seven_day",
    utilization: 42,
  } as const;

  it("reads a fraction as it is", () => {
    expect(rateLimitEvent(fraction)).toEqual([
      {
        type: "rate_limit",
        window: "session",
        windowMinutes: 300,
        utilization: 0.42,
        resetsAt: new Date(1_796_400_000 * 1000).toISOString(),
        rejected: false,
        source: "rate_limit_event",
      },
    ]);
  });

  it("reads a percentage as the same fraction", () => {
    expect(rateLimitEvent(percentage)[0]).toMatchObject({ window: "weekly", utilization: 0.42 });
  });

  it("keeps a missing utilisation unknown and ignores other limits", () => {
    expect(rateLimitEvent({ status: "rejected", rateLimitType: "five_hour" })[0]).toMatchObject({
      utilization: null,
      rejected: true,
    });
    expect(rateLimitEvent({ status: "allowed", rateLimitType: "overage", utilization: 0.5 })).toEqual([]);
  });

  it("reports a refusal in its text as a used-up window from the refusal", () => {
    const stream = new ClaudeStream();
    const events = stream.translate({
      type: "result",
      subtype: "success",
      result: "You've hit your 5-hour limit · resets 4:50pm (America/Fortaleza)",
      is_error: true,
      total_cost_usd: 0,
      duration_ms: 1,
      modelUsage: {},
    } as unknown as Parameters<ClaudeStream["translate"]>[0]);
    expect(events[0]).toMatchObject({
      type: "rate_limit",
      utilization: 1,
      rejected: true,
      source: "refusal",
    });
  });

  it("records no rate limit for a successful turn whose text quotes the refusal", () => {
    const stream = new ClaudeStream();
    const events = stream.translate({
      type: "result",
      subtype: "success",
      result: "You've hit your 5-hour limit · resets 4:50pm (America/Fortaleza)",
      is_error: false,
      total_cost_usd: 0,
      duration_ms: 1,
      modelUsage: {},
    } as unknown as Parameters<ClaudeStream["translate"]>[0]);
    expect(events.map((e) => e.type)).toEqual(["result"]);
    expect(events[0]).toMatchObject({ isError: false });
  });
});
