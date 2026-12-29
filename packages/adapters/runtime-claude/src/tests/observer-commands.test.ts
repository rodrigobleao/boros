import { RunReportSchema } from "@boros/application";
import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { RunObserver } from "../observer.ts";
import { assistant, init, result, SESSION, toolCall, toolResult } from "../testing/messages.ts";
import { LIMITS } from "../testing/observe.ts";

const STARTED_AT_MS = 10_000;

const ENDED_AT_MS = 20_000;

type Seen = readonly [atMs: number, message: unknown];

const callBlock = (id: string) => ({ type: "tool_use", id, name: "Bash", input: {} });

const resultBlock = (id: string) => ({ type: "tool_result", tool_use_id: id, content: "ok" });

const command = (id: string) => toolCall(id, "Bash", { command: "pnpm test" });

function observerThatSaw(...seen: readonly Seen[]): RunObserver {
  const observer = new RunObserver(undefined, STARTED_AT_MS, LIMITS, "write");
  for (const [atMs, message] of seen) observer.see(message, atMs);
  return observer;
}

function messageHolding(type: "assistant" | "user", content: readonly unknown[]) {
  return { type, message: { content } };
}

describe("how long the commands of a run of Claude Code took", () => {
  it.each<[string, number, Seen[]]>([
    [
      "each call for its own time when one came after the other",
      1_500,
      [
        [11_000, command("c1")],
        [12_000, toolResult("c1")],
        [13_000, command("c2")],
        [13_500, toolResult("c2")],
      ],
    ],
    [
      "the time of two calls that overlap once",
      4_000,
      [
        [11_000, command("c1")],
        [12_000, command("c2")],
        [13_000, toolResult("c1")],
        [15_000, toolResult("c2")],
      ],
    ],
    [
      "the time of a call within another once",
      4_000,
      [
        [11_000, command("c1")],
        [12_000, command("c2")],
        [13_000, toolResult("c2")],
        [15_000, toolResult("c1")],
      ],
    ],
    [
      "the calls of one message, answered in one message, once",
      2_000,
      [
        [11_000, messageHolding("assistant", [callBlock("c1"), callBlock("c2")])],
        [13_000, messageHolding("user", [resultBlock("c1"), resultBlock("c2")])],
      ],
    ],
    [
      "a call that its message says after some words",
      2_000,
      [
        [11_000, messageHolding("assistant", [{ type: "text", text: "Now the tests." }, callBlock("c1")])],
        [13_000, messageHolding("user", [{ type: "text", text: "Go on." }, resultBlock("c1")])],
      ],
    ],
    [
      "a call until its result, whatever the result holds",
      2_000,
      [
        [11_000, command("c1")],
        [13_000, toolResult("c1", { content: null })],
      ],
    ],
    [
      "neither a block of another kind that has an id as a call, nor one that names a call as its result",
      3_000,
      [
        [11_000, messageHolding("assistant", [{ ...callBlock("s1"), type: "server_tool_use" }])],
        [12_000, command("c1")],
        [13_000, messageHolding("user", [{ ...resultBlock("c1"), type: "web_search_tool_result" }])],
        [15_000, toolResult("c1")],
      ],
    ],
    [
      "nothing for a result that answers no open call, whether or not another call is open",
      3_000,
      [
        [11_000, toolResult("unknown")],
        [12_000, command("c1")],
        [13_000, toolResult("unknown")],
        [15_000, toolResult("c1")],
        [17_000, toolResult("c1")],
      ],
    ],
    ["nothing for a session that spoke and called no tool", 0, [[11_000, assistant("Nothing to run.")]]],
  ])("counts %s", (_, commandsMs, seen) => {
    const observer = observerThatSaw([10_500, init], ...seen, [19_000, result()]);
    const report = observer.report(ENDED_AT_MS);
    expect(report.usage).toMatchObject({ commandsMs, durationMs: 10_000 });
    expect(RunReportSchema.parse(report).usage.commandsMs).toBe(commandsMs);
  });

  it("counts a call that is open when the session breaks until the end, though the session left no result", () => {
    const observer = observerThatSaw([10_500, init], [12_000, command("c1")]);
    observer.broke(new Error("the process exited with code 1"));
    expect(observer.report(ENDED_AT_MS).usage).toEqual({
      ...NO_USAGE,
      durationMs: 10_000,
      commandsMs: 8_000,
      notKnown: true,
      model: "claude-sonnet-5-5",
    });
  });

  it("counts a call that is open when the run is told to stop until that moment, and not its late result", () => {
    const observer = observerThatSaw([11_000, command("c1")]);
    observer.stop(14_000);
    expect(observer.report(ENDED_AT_MS).usage).toMatchObject({ commandsMs: 3_000, notKnown: true });
    observer.see(toolResult("c1"), 16_000);
    expect(observer.report(ENDED_AT_MS).usage.commandsMs).toBe(3_000);
  });

  it("counts a call that opens after the run was told to stop for its own time alone", () => {
    const observer = observerThatSaw([11_000, command("c1")]);
    observer.stop(14_000);
    observer.see(command("c2"), 15_000);
    observer.see(toolResult("c2"), 15_500);
    expect(observer.report(ENDED_AT_MS).usage.commandsMs).toBe(3_500);
  });

  it("counts only the time of this run when it picks up a session whose last run left a call open", () => {
    const before = { id: SESSION, totals: NO_USAGE };
    const observer = new RunObserver(before, STARTED_AT_MS, LIMITS, "write");
    observer.see(toolResult("call-of-the-run-before"), 12_000);
    observer.see(command("c1"), 13_000);
    observer.see(toolResult("c1"), 14_000);
    observer.see(result(), 15_000);
    expect(observer.report(ENDED_AT_MS).usage).toMatchObject({ commandsMs: 1_000, durationMs: 10_000 });
  });

  it("is left out when the session never said anything, told to stop or not", () => {
    const silent = observerThatSaw();
    expect(silent.report(ENDED_AT_MS).usage).not.toHaveProperty("commandsMs");
    silent.stop(12_000);
    expect(silent.report(ENDED_AT_MS).usage).not.toHaveProperty("commandsMs");
  });

  it("takes nothing away for a call that ended before it began, on a clock that was set back", () => {
    const observer = observerThatSaw(
      [11_000, command("c1")],
      [13_000, toolResult("c1")],
      [14_000, command("c2")],
      [13_500, toolResult("c2")],
    );
    expect(observer.report(ENDED_AT_MS).usage.commandsMs).toBe(2_000);
  });

  it("is never more than the time of the run, on a clock that was set back", () => {
    const observer = observerThatSaw([11_000, command("c1")], [19_000, toolResult("c1")]);
    expect(observer.report(14_000).usage).toMatchObject({ commandsMs: 4_000, durationMs: 4_000 });
  });
});
