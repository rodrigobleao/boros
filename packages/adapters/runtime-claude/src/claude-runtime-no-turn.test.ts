import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRequest } from "@boros/application/testing";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClaudeRuntime, type StartSession } from "./claude-runtime.ts";
import { SILENCE_AFTER_QUEUED_NOTICE_LIMIT_MS } from "./constants.ts";
import { assistant, init, rateLimit, result, SESSION } from "./testing/messages.ts";
import { sessionsThatSay, sessionThatPauses } from "./testing/scripted-sessions.ts";

const workspace = mkdtempSync(join(tmpdir(), "boros-claude-no-turn-"));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

const request = runRequest({
  path: workspace,
  brief: { opening: "The whole brief.", followUp: "Only the news." },
});

const noTurn = result({
  subtype: "error_during_execution",
  is_error: true,
  num_turns: 0,
  result: "",
  structured_output: undefined,
});

const NO_TURN_WHY = "Claude Code took no turn of the run: it gave no detail.";

describe("a run with Claude Code whose session took no turn", () => {
  it("starts over once in a new session, told everything, when the session it picked up took no turn", async () => {
    const { startSession, started } = sessionsThatSay([init, noTurn], [init, result()]);
    const report = await new ClaudeRuntime({ startSession }).start({ ...request, session: SESSION });

    expect(started.map((session) => session.told)).toEqual(["Only the news.", "The whole brief."]);
    expect(started[0]?.options.resume).toBe(SESSION);
    expect(started[1]?.options).not.toHaveProperty("resume");
    expect(report.ending.kind).toBe("answered");
    expect(report.usage.outputTokens).toBe(800);
  });

  it("puts off, without an instant, a run whose new session took no turn either", async () => {
    const { startSession, started } = sessionsThatSay([init, noTurn], [init, noTurn]);
    const report = await new ClaudeRuntime({ startSession }).start({ ...request, session: SESSION });

    expect(started).toHaveLength(2);
    expect(report.ending).toEqual({ kind: "postponed", why: NO_TURN_WHY });
  });

  it("puts off, and does not start over, a run in a new session that took no turn", async () => {
    const { startSession, started } = sessionsThatSay([init, noTurn], [init, result()]);
    const report = await new ClaudeRuntime({ startSession }).start(request);

    expect(started).toHaveLength(1);
    expect(report.ending).toEqual({ kind: "postponed", why: NO_TURN_WHY });
  });

  it("does not start over when the session it picked up was refused for quota with no turn", async () => {
    const nothingConsumed = result({ ...noTurn, modelUsage: {}, total_cost_usd: 0 });
    const refused = [init, rateLimit("rejected", 1_800_000_000), nothingConsumed];
    const { startSession, started } = sessionsThatSay(refused, [init, result()]);
    const report = await new ClaudeRuntime({ startSession }).start({ ...request, session: SESSION });

    expect(started).toHaveLength(1);
    expect(report.ending).toMatchObject({ kind: "postponed", until: 1_800_000_000_000 });
  });

  it("hands the order to stop on to the new session it starts over in", async () => {
    const stop = new AbortController();
    const { startSession, started } = sessionsThatSay([init, noTurn], [init]);
    const stoppedInTheSecond: StartSession = (params) => {
      const session = startSession(params);
      if (started.length === 2) stop.abort();
      return session;
    };
    const runtime = new ClaudeRuntime({ startSession: stoppedInTheSecond });
    const report = await runtime.start({ ...request, session: SESSION }, stop.signal);
    expect(started[1]).toMatchObject({ interrupted: true });
    expect(report.ending.kind).toBe("failed");
  });

  it("does not start over when the session it picked up answered with no turn", async () => {
    const { startSession, started } = sessionsThatSay([init, result({ num_turns: 0 })], [init, result()]);
    const report = await new ClaudeRuntime({ startSession }).start({ ...request, session: SESSION });

    expect(started).toHaveLength(1);
    expect(report.ending.kind).toBe("answered");
  });
});

describe("a run whose picked-up session answered a queued notice and not yet the prompt", () => {
  const LIMIT_MS = SILENCE_AFTER_QUEUED_NOTICE_LIMIT_MS;
  const noticeAnswered = { pauseMs: 0, message: result({ num_turns: 0, structured_output: undefined }) };
  const answered = result({ structured_output: "from the session it picked up" });

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function runAfterNotice(...later: { pauseMs: number; message: unknown }[]) {
    const pickedUp = sessionThatPauses(noticeAnswered, ...later);
    const anew = sessionsThatSay([init, result({ structured_output: "from a new session" })]);
    const startSession: StartSession = (params) =>
      params.options.resume === undefined ? anew.startSession(params) : pickedUp(params);
    const running = new ClaudeRuntime({ startSession }).start({ ...request, session: SESSION });
    await vi.advanceTimersByTimeAsync(LIMIT_MS * 4);
    return {
      ending: (await running).ending,
      timersLeft: vi.getTimerCount(),
      startedAnew: anew.started.length,
    };
  }

  it("leaves no timer behind when the session it picked up ends by itself with nothing more", async () => {
    const { startSession, started } = sessionsThatSay([noticeAnswered.message], [init, result()]);
    const report = await new ClaudeRuntime({ startSession }).start({ ...request, session: SESSION });
    expect(started).toHaveLength(2);
    expect(report.ending.kind).toBe("answered");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts over in a new session when the one it picked up then says nothing for the whole limit", async () => {
    const { ending, startedAnew } = await runAfterNotice({ pauseMs: LIMIT_MS + 1, message: answered });
    expect(startedAnew).toBe(1);
    expect(ending).toEqual({ kind: "answered", answer: "from a new session" });
  });

  it.each([
    ["answers within the limit", [{ pauseMs: LIMIT_MS - 1, message: answered }]],
    [
      "says something else within the limit each time",
      [
        { pauseMs: LIMIT_MS - 1, message: init },
        { pauseMs: LIMIT_MS - 1, message: answered },
      ],
    ],
    [
      "works in silence for longer once the agent spoke",
      [
        { pauseMs: 0, message: assistant("Working on it.") },
        { pauseMs: LIMIT_MS * 2, message: answered },
      ],
    ],
  ])("waits for the answer, and leaves no timer behind, when the session %s", async (_, later) => {
    const { ending, startedAnew, timersLeft } = await runAfterNotice(...later);
    expect(startedAnew).toBe(0);
    expect(ending).toEqual({ kind: "answered", answer: "from the session it picked up" });
    expect(timersLeft).toBe(0);
  });
});
