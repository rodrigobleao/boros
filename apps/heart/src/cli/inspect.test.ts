import { describe, expect, it } from "vitest";
import { type ControlDeps, HeartAnswerError, postControl } from "./control";
import { type InspectPost, runInspect } from "./inspect";

const TOOLS = [
  {
    name: "get_card",
    description: "Read a card\nmore",
    arguments: { id: { type: "string", description: "Card id" } },
  },
  {
    name: "fake_long",
    description: "A long answer",
    arguments: { n: { type: "integer" }, cursor: { type: "string" }, deep: { type: "boolean" } },
  },
];

function fake(output = "ok") {
  const calls: Array<Record<string, unknown>> = [];
  const post: InspectPost = async (body) => {
    calls.push(body);
    if (body.tool === undefined) return { tools: TOOLS };
    if (body.tool === "nope") throw new HeartAnswerError("unknown inspector tool: nope");
    return { output };
  };
  return { calls, post };
}

describe("boros inspect", () => {
  it("lists every tool the heart returns with its description", async () => {
    const { post } = fake();
    const text = await runInspect([], post);
    expect(text).toContain("get_card");
    expect(text).toContain("Read a card");
    expect(text).not.toContain("more");
    expect(text).toContain("fake_long");
    expect(text).toContain("A long answer");
  });

  it("prints a tool's arguments from its input schema with --help", async () => {
    const { post, calls } = fake();
    const text = await runInspect(["fake_long", "--help"], post);
    expect(text).toContain("--n <integer>");
    expect(text).toContain("--cursor <string>");
    expect(calls.every((c) => c.tool === undefined)).toBe(true);
  });

  it("sends the tool and its arguments typed by the schema and prints the output", async () => {
    const { post, calls } = fake("the output");
    expect(await runInspect(["fake_long", "--n", "5", "--deep"], post)).toBe("the output");
    expect(calls.at(-1)).toEqual({ tool: "fake_long", args: { n: 5, deep: true } });
  });

  it("sends --project as the scope unless the tool has an argument of that name", async () => {
    const { post, calls } = fake();
    await runInspect(["get_card", "--id=APP-1", "--project", "app"], post);
    expect(calls.at(-1)).toEqual({ tool: "get_card", args: { id: "APP-1" }, project: "app" });
  });

  it("refuses an argument the tool does not take and a number that is not one", async () => {
    const { post } = fake();
    await expect(runInspect(["get_card", "--bogus", "1"], post)).rejects.toThrow("no argument --bogus");
    await expect(runInspect(["fake_long", "--n", "many"], post)).rejects.toThrow("takes a number");
  });

  it("reports the heart's reason for an unknown tool", async () => {
    const { post } = fake();
    await expect(runInspect(["nope"], post)).rejects.toThrow("unknown inspector tool: nope");
  });

  it("prints the exact command for the next page after a long output", async () => {
    const page =
      'xxx\n\n[Characters 0–40000 of 90000. Call again with the same input and cursor "40000" for the next page.]';
    const { post } = fake(page);
    const text = await runInspect(["fake_long", "--n", "9", "--cursor", "20000"], post);
    expect(text).toContain(page);
    expect(text.endsWith("Next page: boros inspect fake_long --n 9 --cursor 40000")).toBe(true);
  });

  it("reads the heart's 400 reason through postControl", async () => {
    const deps: ControlDeps = {
      token: "t",
      port: 1,
      fetch: async () => new Response(JSON.stringify({ error: "invalid arguments for x" }), { status: 400 }),
    };
    await expect(postControl(deps, "/api/cli/inspect", {})).rejects.toThrow("invalid arguments for x");
  });
});
