import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRequest } from "@boros/application/testing";
import { NO_USAGE } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { ClaudeRuntime, type StartSession } from "../claude-runtime.ts";
import { init, result, toolCall, toolResult } from "../testing/messages.ts";

const workspace = mkdtempSync(join(tmpdir(), "boros-claude-commands-"));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

type HandClock = { nowMs: number };

const command = toolCall("c1", "Bash", { command: "pnpm test" });

function usageOfSession(says: (clock: HandClock) => Generator<unknown>, stop?: AbortSignal) {
  const clock: HandClock = { nowMs: 1_000 };
  const startSession: StartSession = () => {
    async function* messages(): AsyncGenerator<unknown> {
      yield* says(clock);
    }
    return Object.assign(messages(), { interrupt: async () => undefined, close: () => {} });
  };
  const runtime = new ClaudeRuntime({ startSession, environment: {}, now: () => clock.nowMs });
  return runtime.start(runRequest({ path: workspace }), stop).then(({ usage }) => usage);
}

describe("how long the commands of a run took, by the clock of its runtime", () => {
  it("is read when each message of the session comes", async () => {
    const usage = await usageOfSession(function* (clock) {
      yield init;
      clock.nowMs = 3_000;
      yield command;
      clock.nowMs = 7_000;
      yield toolResult("c1");
      clock.nowMs = 10_000;
      yield result();
    });
    expect(usage).toMatchObject({ commandsMs: 4_000, durationMs: 9_000 });
  });

  it("is over at the result that ends the turn, whatever the session goes on to say", async () => {
    const usage = await usageOfSession(function* (clock) {
      yield init;
      clock.nowMs = 3_000;
      yield command;
      clock.nowMs = 7_000;
      yield toolResult("c1");
      clock.nowMs = 10_000;
      yield result();
      clock.nowMs = 20_000;
      yield toolCall("c2", "Bash", { command: "pnpm lint" });
      clock.nowMs = 50_000;
    });
    expect(usage).toMatchObject({ commandsMs: 4_000, durationMs: 9_000 });
  });

  it("ends for a call still open when the run is told to stop, though the session ends later with no result", async () => {
    const stop = new AbortController();
    const usage = await usageOfSession(function* (clock) {
      yield init;
      clock.nowMs = 3_000;
      yield command;
      clock.nowMs = 8_000;
      stop.abort();
      clock.nowMs = 12_000;
    }, stop.signal);
    expect(usage).toEqual({
      ...NO_USAGE,
      durationMs: 11_000,
      commandsMs: 5_000,
      notKnown: true,
      model: "claude-sonnet-5-5",
    });
  });
});
