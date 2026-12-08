import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { ClaudeStream } from "./claude";
import type { AgentEvent } from "./types";

/** The parts of the SDK's messages the adapter reads. */
const message = (m: object) => m as unknown as SDKMessage;
const event = (e: object, extra: object = {}) =>
  message({ type: "stream_event", parent_tool_use_id: null, event: e, ...extra });

function oneCall(stream: ClaudeStream, clock: { at: number }): AgentEvent[] {
  const start = event(
    {
      type: "message_start",
      message: {
        model: "claude-opus-5-5",
        usage: {
          input_tokens: 10,
          output_tokens: 1,
          cache_read_input_tokens: 100,
          cache_creation_input_tokens: 30,
          cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 20 },
        },
      },
    },
    { ttft_ms: 200 },
  );
  const out = stream.translate(start);
  clock.at += 800;
  out.push(
    ...stream.translate(
      event({
        type: "message_delta",
        usage: { output_tokens: 50, output_tokens_details: { thinking_tokens: 20 } },
      }),
    ),
    ...stream.translate(event({ type: "message_stop" })),
  );
  return out;
}

const modelUsage = (turns: number) => ({
  "claude-opus-5-5": {
    inputTokens: 10 * turns,
    outputTokens: 50 * turns,
    cacheReadInputTokens: 100 * turns,
    cacheCreationInputTokens: 30 * turns,
    cacheCreationEphemeral1hInputTokens: 20 * turns,
    thinkingTokens: 20 * turns,
    webSearchRequests: 0,
    costUSD: 0.5 * turns,
  },
});
const result = (usage: object) =>
  message({
    type: "result",
    subtype: "success",
    result: "done",
    is_error: false,
    duration_ms: 5,
    total_cost_usd: 1,
    modelUsage: usage,
  });
const models = (events: AgentEvent[]) => events.flatMap((e) => (e.type === "result" ? (e.models ?? []) : []));

describe("claude usage", () => {
  it("reports each model call with its tokens and latency", () => {
    const clock = { at: 1_000 };
    const stream = new ClaudeStream({}, () => clock.at);
    const events = [...oneCall(stream, clock), ...oneCall(stream, clock)];
    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({
      type: "llm_call",
      call: {
        provider: "anthropic",
        responseModel: "claude-opus-5-5",
        latencyMs: 1_000,
        inputTokens: 140,
        outputTokens: 50,
        cacheReadInputTokens: 100,
        cacheCreationInputTokens: 30,
        cacheCreation1hInputTokens: 20,
        reasoningOutputTokens: 20,
        webSearchRequests: 0,
      },
    });
  });

  it("reports what each turn added to the session's cumulative totals", () => {
    const stream = new ClaudeStream();
    stream.translate(result(modelUsage(1)));
    expect(models(stream.translate(result(modelUsage(3))))).toEqual([
      {
        provider: "anthropic",
        model: "claude-opus-5-5",
        costUsd: 1,
        usage: {
          inputTokens: 280,
          outputTokens: 100,
          cacheReadInputTokens: 200,
          cacheCreationInputTokens: 60,
          cacheCreation1hInputTokens: 40,
          reasoningOutputTokens: 40,
          webSearchRequests: 0,
        },
      },
    ]);
  });

  it("does not count the earlier turns a resumed session carries", () => {
    const stream = new ClaudeStream({ resumed: true });
    expect(models(stream.translate(result(modelUsage(4))))).toEqual([]);
    expect(models(stream.translate(result(modelUsage(5))))[0]?.costUsd).toBe(0.5);
  });

  it("gives no cost for a model the SDK could only guess the price of", () => {
    const usage = { "claude-opus-5-5": { ...modelUsage(1)["claude-opus-5-5"], costBasis: "unknown" } };
    expect(models(new ClaudeStream().translate(result(usage)))[0]?.costUsd).toBeNull();
  });

  it("reports a call that was cut before it stopped", () => {
    const stream = new ClaudeStream();
    stream.translate(
      event({
        type: "message_start",
        message: { model: "claude-opus-5-5", usage: { input_tokens: 10, output_tokens: 1 } },
      }),
    );
    expect(stream.translate(result({})).map((e) => e.type)).toEqual(["llm_call", "result"]);
  });
});
