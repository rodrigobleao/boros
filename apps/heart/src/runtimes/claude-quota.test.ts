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

describe("Claude quota refusals wrapped in a failed compaction (boros#1285)", () => {
  // 13:57 in Fortaleza (UTC-3) on 2026-12-04.
  const now = Date.parse("2026-12-04T16:57:00Z");
  const WEEKLY =
    "Prompt is too long · automatic compaction failed: You've hit your weekly limit · resets 9pm (America/Fortaleza)";
  const SESSION =
    "Prompt is too long · automatic compaction failed: You've hit your 5-hour limit · resets 4:50pm (America/Fortaleza)";
  type Message = Parameters<ClaudeStream["translate"]>[0];
  const result = (text: string, isError: boolean): Message =>
    ({
      type: "result",
      subtype: "success",
      result: text,
      is_error: isError,
      total_cost_usd: 0,
      duration_ms: 1,
      modelUsage: {},
    }) as unknown as Message;
  const assistant = (text: string, extra: { model?: string; error?: string } = {}): Message =>
    ({
      type: "assistant",
      message: { model: extra.model ?? "claude-opus-5-5", content: [{ type: "text", text }] },
      parent_tool_use_id: null,
      ...(extra.error ? { error: extra.error } : {}),
    }) as unknown as Message;
  const user = (content: unknown): Message =>
    ({ type: "user", message: { role: "user", content }, parent_tool_use_id: null }) as unknown as Message;
  /** Every event a stream on the injected clock makes of the messages. */
  const translate = (...messages: Message[]) => {
    const stream = new ClaudeStream({}, () => now);
    return messages.flatMap((m) => stream.translate(m));
  };

  it("emits a weekly quota event resetting at the next 9pm in Fortaleza and delivers no answer", () => {
    const events = translate(assistant(WEEKLY, { model: "<synthetic>" }), result(WEEKLY, false));
    expect(events.filter((e) => e.type === "text")).toEqual([]);
    expect(events.filter((e) => e.type === "rate_limit")).toEqual([
      {
        type: "rate_limit",
        window: "weekly",
        windowMinutes: 7 * 24 * 60,
        utilization: 1,
        resetsAt: "2026-12-05T00:00:00.000Z",
        rejected: true,
        source: "refusal",
      },
    ]);
    expect(events.at(-1)).toMatchObject({ type: "result", isError: true });
  });

  it("reads the session window and its own reset time from the session-limit variant", () => {
    const events = translate(result(SESSION, true));
    expect(events[0]).toMatchObject({
      type: "rate_limit",
      window: "session",
      resetsAt: "2026-12-04T19:50:00.000Z",
      rejected: true,
    });
    expect(quotaRefusal(SESSION, new Date(now))).toEqual({
      window: "session",
      resetsAt: "2026-12-04T19:50:00.000Z",
    });
  });

  it("emits no quota event for the sentence inside a user message", () => {
    expect(translate(user(WEEKLY)).filter((e) => e.type === "rate_limit")).toEqual([]);
  });

  it("emits no quota event for the sentence inside a tool result or a file's content", () => {
    const toolResult = user([{ type: "tool_result", tool_use_id: "t1", content: WEEKLY }]);
    const file = user([
      { type: "tool_result", tool_use_id: "t2", content: `1\tconst refusal = "${WEEKLY}";\n2\texport {};` },
    ]);
    const events = translate(toolResult, file, result("Read the file.", false));
    expect(events.filter((e) => e.type === "rate_limit")).toEqual([]);
  });

  it("emits no quota event for the sentence quoted in a normal assistant answer", () => {
    const answer = `Claude Code printed this when it ran out: "${WEEKLY}". It is a quota refusal.`;
    const events = translate(assistant(answer), result(answer, false));
    expect(events.filter((e) => e.type === "rate_limit")).toEqual([]);
    expect(events.filter((e) => e.type === "text")).toEqual([{ type: "text", text: answer }]);
    expect(events.at(-1)).toMatchObject({ type: "result", isError: false });
  });

  it("emits no quota event for an answer that starts with the sentence and goes on explaining it", () => {
    const answer = `${WEEKLY} — that is the error in your log.`;
    const events = translate(assistant(answer), result(answer, false));
    expect(events.filter((e) => e.type === "rate_limit")).toEqual([]);
    expect(events.filter((e) => e.type === "text")).toEqual([{ type: "text", text: answer }]);
    expect(events.at(-1)).toMatchObject({ type: "result", isError: false });
  });

  it("reads the next 9pm after a weekly reading that names that same reset", () => {
    const stream = new ClaudeStream({}, () => now);
    stream.translate({
      type: "rate_limit_event",
      rate_limit_info: {
        status: "allowed_warning",
        rateLimitType: "seven_day",
        utilization: 0.97,
        resetsAt: Date.parse("2026-12-05T00:00:00Z") / 1000,
      },
    } as unknown as Message);
    expect(stream.translate(result(WEEKLY, false))[0]).toMatchObject({
      window: "weekly",
      resetsAt: "2026-12-05T00:00:00.000Z",
    });
  });

  it("reads the next 9pm on a clock that is not on the minute", () => {
    const events = new ClaudeStream({}, () => Date.parse("2026-12-04T16:57:45Z")).translate(
      result(WEEKLY, false),
    );
    expect(events[0]).toMatchObject({ window: "weekly", resetsAt: "2026-12-05T00:00:00.000Z" });
  });

  it("emits no quota event for a plain context overflow with no quota cause", () => {
    const events = translate(result("Prompt is too long", true));
    expect(events.map((e) => e.type)).toEqual(["result"]);
    expect(quotaRefusal("Prompt is too long", new Date(now))).toBeNull();
    expect(quotaRefusal("Prompt is too long · automatic compaction failed", new Date(now))).toBeNull();
  });
});
