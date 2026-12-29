import { MAX_FETCHED_TEXT_CHARS, MAX_FETCHES, RunReportSchema } from "@boros/application";
import { describe, expect, it } from "vitest";
import { RunObserver } from "../observer.ts";
import {
  assistant,
  fetchCall,
  fetchOutput,
  fetchResult,
  init,
  refusedResult,
  result,
  searchCall,
  toolCall,
  toolResult,
} from "../testing/messages.ts";
import { LIMITS, reportOf } from "../testing/observe.ts";

const PAGE = "https://example.com/caching";

const PAGE_TEXT = "Builds are cached by the hash of their inputs.";

function researched(messages: unknown[]) {
  return reportOf(messages, undefined, undefined, "web");
}

describe("the report of a research run of Claude Code", () => {
  it("lists a fetch that answered, with the text that the tool gave the run", () => {
    const report = researched([init, fetchCall("f1", PAGE), fetchResult("f1", PAGE, PAGE_TEXT), result()]);
    expect(report.fetched).toEqual([{ status: "answered", address: PAGE, text: PAGE_TEXT }]);
    expect(RunReportSchema.parse(report)).toEqual(report);
  });

  it("lists the fetches in the order of their calls, whatever the order of their results", () => {
    const other = "https://example.org/builds";
    const report = researched([
      init,
      fetchCall("f1", PAGE),
      fetchCall("f2", other),
      fetchResult("f2", other, "Other words."),
      fetchResult("f1", PAGE, PAGE_TEXT),
      result(),
    ]);
    expect(report.fetched).toEqual([
      { status: "answered", address: PAGE, text: PAGE_TEXT },
      { status: "answered", address: other, text: "Other words." },
    ]);
  });

  it.each([
    ["a status of 199", 199, "unanswered"],
    ["a status of 200", 200, "answered"],
    ["a status of 299", 299, "answered"],
    ["a status of 300", 300, "unanswered"],
    ["a status of 404", 404, "unanswered"],
  ])("reads whether a fetch answered from what the tool says of it: %s", (_, code, status) => {
    const report = researched([
      init,
      fetchCall("f1", PAGE),
      fetchResult("f1", PAGE, PAGE_TEXT, code),
      result(),
    ]);
    expect(report.fetched?.[0]?.status).toBe(status);
  });

  it("lists a fetch that was refused as one that did not answer", () => {
    const report = researched([init, fetchCall("f1", PAGE), refusedResult("f1"), result()]);
    expect(report.fetched).toEqual([{ status: "unanswered", address: PAGE }]);
  });

  it("lists a fetch that Claude Code marks an error as one that did not answer, whatever its output says", () => {
    const failed = toolResult("f1", {
      is_error: true,
      content: PAGE_TEXT,
      tool_use_result: fetchOutput(PAGE, 200, PAGE_TEXT),
    });
    expect(researched([init, fetchCall("f1", PAGE), failed, result()]).fetched).toEqual([
      { status: "unanswered", address: PAGE },
    ]);
  });

  it.each([
    ["no output", toolResult("f1", { content: PAGE_TEXT })],
    ["an output that is a text", toolResult("f1", { content: PAGE_TEXT, tool_use_result: "Fetched." })],
    ["a call still running", toolResult("f1", { content: "…", tool_use_result: { detachedToolCall: true } })],
  ])("lists a fetch whose result holds %s as one that did not answer", (_, given) => {
    expect(researched([init, fetchCall("f1", PAGE), given, result()]).fetched).toEqual([
      { status: "unanswered", address: PAGE },
    ]);
  });

  it("takes the text of a result given as blocks, one block to a line, and no block that is not text", () => {
    const blocks = [
      { type: "text", text: "Builds are cached." },
      { type: "image", source: {} },
      { type: "thinking", text: "The page may be old." },
      { type: "text", text: "By their inputs." },
    ];
    const given = toolResult("f1", { content: blocks, tool_use_result: fetchOutput(PAGE, 200, "") });
    expect(researched([init, fetchCall("f1", PAGE), given, result()]).fetched).toEqual([
      { status: "answered", address: PAGE, text: "Builds are cached.\nBy their inputs." },
    ]);
  });

  it("lists a fetch that answered with no text as one that gave the run an empty text", () => {
    const given = toolResult("f1", { tool_use_result: fetchOutput(PAGE, 200, "") });
    expect(researched([init, fetchCall("f1", PAGE), given, result()]).fetched).toEqual([
      { status: "answered", address: PAGE, text: "" },
    ]);
  });

  it("reads no output that a message holds for several results", () => {
    const other = "https://example.org/builds";
    const both = {
      ...toolResult("f1", { content: PAGE_TEXT }),
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "f1", content: PAGE_TEXT },
          { type: "tool_result", tool_use_id: "f2", content: "Other words." },
        ],
      },
      tool_use_result: fetchOutput(PAGE, 200, PAGE_TEXT),
    };
    expect(researched([init, fetchCall("f1", PAGE), fetchCall("f2", other), both, result()]).fetched).toEqual(
      [
        { status: "unanswered", address: PAGE },
        { status: "unanswered", address: other },
      ],
    );
  });

  it("cuts a text longer than the limit of the contract to that limit", () => {
    const long = `${"a".repeat(MAX_FETCHED_TEXT_CHARS)}b`;
    const report = researched([init, fetchCall("f1", PAGE), fetchResult("f1", PAGE, long), result()]);
    expect(report.fetched).toEqual([
      { status: "answered", address: PAGE, text: "a".repeat(MAX_FETCHED_TEXT_CHARS) },
    ]);
  });

  it("keeps the first fetches when there are more than the count of the contract", () => {
    const calls = Array.from({ length: MAX_FETCHES + 1 }, (_, index) =>
      fetchCall(`f${index}`, `https://example.com/${index}`),
    );
    const report = researched([init, ...calls, result()]);
    expect(report.fetched).toHaveLength(MAX_FETCHES);
    expect(report.fetched?.at(-1)).toEqual({
      status: "unanswered",
      address: `https://example.com/${MAX_FETCHES - 1}`,
    });
    expect(RunReportSchema.safeParse(report).success).toBe(true);
  });

  it("leaves out an address that the contract does not take, and the report still parses", () => {
    const report = researched([
      init,
      fetchCall("f1", "file:///etc/passwd"),
      fetchResult("f1", "file:///etc/passwd", "root:x:0:0"),
      fetchCall("f2", PAGE),
      fetchResult("f2", PAGE, PAGE_TEXT),
      result(),
    ]);
    expect(report.fetched).toEqual([{ status: "answered", address: PAGE, text: PAGE_TEXT }]);
    expect(RunReportSchema.safeParse(report).success).toBe(true);
  });

  it("does not list a search, nor a call of any other tool", () => {
    const report = researched([
      init,
      searchCall("s1", "how others cache builds"),
      toolResult("s1", {
        content: "Results.",
        tool_use_result: { query: "how others cache builds", results: [] },
      }),
      toolCall("b1", "Bash", { command: "env" }),
      refusedResult("b1"),
      result(),
    ]);
    expect(report.fetched).toEqual([]);
  });

  it("does not list a result with no call before it, and lists a call with no result as one that did not answer", () => {
    const report = researched([init, fetchResult("f0", PAGE, PAGE_TEXT), fetchCall("f1", PAGE), result()]);
    expect(report.fetched).toEqual([{ status: "unanswered", address: PAGE }]);
  });

  it("keeps the first address of a call that is said twice", () => {
    const report = researched([
      init,
      fetchCall("f1", PAGE),
      fetchCall("f1", "https://example.org/other"),
      fetchResult("f1", PAGE, PAGE_TEXT),
      result(),
    ]);
    expect(report.fetched).toEqual([{ status: "answered", address: PAGE, text: PAGE_TEXT }]);
  });

  it("skips a call or a result in a form it does not know", () => {
    const report = researched([
      init,
      toolCall("f1", "WebFetch", { prompt: "No address." }),
      { type: "user", message: { role: "user", content: "A text, not blocks." } },
      { type: "user", message: { role: "user", content: [{ type: "tool_result", content: PAGE_TEXT }] } },
      { type: "assistant", message: { content: "not blocks" } },
      fetchCall("f2", PAGE),
      result(),
    ]);
    expect(report.fetched).toEqual([{ status: "unanswered", address: PAGE }]);
  });

  const call = { type: "tool_use", id: "f1", name: "WebFetch", input: { url: PAGE } };

  it.each([
    ["in a message that is not of the agent", { type: "user", message: { content: [call] } }],
    [
      "in a block that is no call of a tool of Claude Code",
      { type: "assistant", message: { content: [{ ...call, type: "server_tool_use" }] } },
    ],
    ["of another tool that takes an address", toolCall("f1", "mcp__browser__open", { url: PAGE })],
  ])("does not list a call %s", (_, message) => {
    expect(researched([init, message, result()]).fetched).toEqual([]);
  });

  const answer = fetchResult("f1", PAGE, PAGE_TEXT);

  it.each([
    ["in a message of the agent", { ...answer, type: "assistant" }],
    [
      "in a block that is no result of a tool of Claude Code",
      {
        ...answer,
        message: { content: [{ type: "mcp_tool_result", tool_use_id: "f1", content: PAGE_TEXT }] },
      },
    ],
  ])("takes no answer of a fetch from a result %s", (_, message) => {
    expect(researched([init, fetchCall("f1", PAGE), message, result()]).fetched).toEqual([
      { status: "unanswered", address: PAGE },
    ]);
  });

  it.each(["write", "read"] as const)("lists nothing for a run with the access %s", (access) => {
    const messages = [init, fetchCall("f1", PAGE), fetchResult("f1", PAGE, PAGE_TEXT), result()];
    const report = reportOf(messages, undefined, undefined, access);
    expect(report).not.toHaveProperty("fetched");
    expect(report.ending.kind).toBe("answered");
  });

  it("lists an empty list for a research run that fetched nothing", () => {
    expect(researched([init, assistant("Nothing to fetch."), result()]).fetched).toEqual([]);
  });

  it("still lists what it had fetched when the run broke or was stopped before its result", () => {
    const broken = new RunObserver(undefined, 0, LIMITS, "web");
    const stopped = new RunObserver(undefined, 0, LIMITS, "web");
    for (const observer of [broken, stopped]) {
      for (const message of [
        init,
        fetchCall("f1", PAGE),
        fetchResult("f1", PAGE, PAGE_TEXT),
        fetchCall("f2", PAGE),
      ])
        observer.see(message, 0);
    }
    broken.broke(new Error("socket closed"));
    stopped.stop(1);
    const lists = [broken.report(1), stopped.report(1)].map(({ ending, fetched }) => ({
      kind: ending.kind,
      fetched,
    }));
    const fetched = [
      { status: "answered", address: PAGE, text: PAGE_TEXT },
      { status: "unanswered", address: PAGE },
    ];
    expect(lists).toEqual([
      { kind: "failed", fetched },
      { kind: "failed", fetched },
    ]);
  });
});
