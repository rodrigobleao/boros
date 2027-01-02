import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_FETCHED_TEXT_CHARS, MAX_FETCHES } from "@boros/application";
import { runRequest } from "@boros/application/testing";
import { afterAll, describe, expect, it, vi } from "vitest";
import { RESEARCH_VARIABLE } from "../research.ts";
import { ScriptedRuntime } from "../scripted-runtime.ts";

const outside = mkdtempSync(join(tmpdir(), "boros-research-"));
afterAll(() => rmSync(outside, { recursive: true, force: true }));

const workspace = join(outside, "workspace");
const runtime = new ScriptedRuntime();

function researched(instructions: string) {
  return runtime.start(runRequest({ path: workspace, purpose: "research", access: "web", instructions }));
}

const refused = {
  kind: "failed",
  why: "The scripted runtime researches only with a script written in JSON, in its instructions or in the variable BOROS_SCRIPTED_RESEARCH of the machine, that holds, under `answer`, the answer and, under `fetched`, the pages the run fetched.",
};

describe("a research run of the scripted runtime", () => {
  it("answers the answer of its instructions and reports the pages they say it fetched, in their order", async () => {
    const answer = { findings: [{ claim: "Books sell.", address: "https://example.com/books" }] };
    const fetched = [
      { status: "answered", address: "https://example.com/books", text: "Books sell." },
      { status: "unanswered", address: "https://example.org/gone" },
    ];
    const report = await researched(JSON.stringify({ answer, fetched }));
    expect(report.ending).toEqual({ kind: "answered", answer });
    expect(report.fetched).toEqual(fetched);
    expect(existsSync(workspace)).toBe(false);
  });

  it("reports the pages fitted to the contract: the first ones, each text cut, none that is not of the web", async () => {
    const pages = Array.from({ length: MAX_FETCHES + 1 }, (_, index) => ({
      status: "answered",
      address: `https://example.com/${index}`,
      text: "w".repeat(MAX_FETCHED_TEXT_CHARS + 1),
    }));
    const fetched = [{ status: "unanswered", address: "file:///etc/hosts" }, ...pages];
    const report = await researched(JSON.stringify({ answer: {}, fetched }));
    expect(report.fetched).toHaveLength(MAX_FETCHES);
    expect(report.fetched?.[0]).toEqual({
      status: "answered",
      address: "https://example.com/0",
      text: "w".repeat(MAX_FETCHED_TEXT_CHARS),
    });
    expect(report.fetched?.at(-1)).toMatchObject({ address: `https://example.com/${MAX_FETCHES - 1}` });
  });

  it("follows the script of the machine when its instructions are questions, and its own when they are a script", async () => {
    const page = { status: "answered", address: "https://example.com/", text: "Books sell." };
    vi.stubEnv(RESEARCH_VARIABLE, JSON.stringify({ answer: { findings: [] }, fetched: [page] }));
    const asked = await researched("1. How do others sell books?");
    expect(asked).toMatchObject({ ending: { kind: "answered", answer: { findings: [] } }, fetched: [page] });
    const own = await researched(JSON.stringify({ answer: { own: true }, fetched: [] }));
    expect(own).toMatchObject({ ending: { kind: "answered", answer: { own: true } }, fetched: [] });
    vi.unstubAllEnvs();
  });

  it("answers with no script in its instructions and none on the machine that it has none", async () => {
    vi.stubEnv(RESEARCH_VARIABLE, undefined);
    expect((await researched("1. How do others sell books?")).ending).toEqual(refused);
    vi.unstubAllEnvs();
  });

  it.each([
    ["words that are not JSON", "Find how others sell books."],
    ["a script of a step", JSON.stringify({ actions: [{ kind: "write", path: "a.txt", content: "x" }] })],
    ["no answer", JSON.stringify({ fetched: [] })],
    ["an answer that is not an object", JSON.stringify({ answer: "Books sell.", fetched: [] })],
    ["no pages", JSON.stringify({ answer: {} })],
    ["a page with no address", JSON.stringify({ answer: {}, fetched: [{ status: "unanswered" }] })],
    ["a key it does not know", JSON.stringify({ answer: {}, fetched: [], actions: [] })],
    [
      "a page that answered without its text",
      JSON.stringify({ answer: {}, fetched: [{ status: "answered", address: "https://example.com/" }] }),
    ],
    [
      "an answered page with a key it does not know",
      JSON.stringify({
        answer: {},
        fetched: [{ status: "answered", address: "https://example.com/", text: "x", path: "a.txt" }],
      }),
    ],
    [
      "an unanswered page with a key it does not know",
      JSON.stringify({
        answer: {},
        fetched: [{ status: "unanswered", address: "https://example.com/", path: "a.txt" }],
      }),
    ],
  ])("fails, saying what it takes, for instructions that hold %s", async (_what, instructions) => {
    const report = await researched(instructions);
    expect(report.ending).toEqual(refused);
    expect(report).not.toHaveProperty("fetched");
    expect(existsSync(join(workspace, "a.txt"))).toBe(false);
  });

  it("reports no fetches for a run that is not research", async () => {
    const plan = { steps: [{ title: "Add the model", instructions: "{}" }], assumptions: [] };
    const asked = runRequest({
      path: workspace,
      purpose: "plan",
      access: "read",
      instructions: JSON.stringify(plan),
    });
    expect(await runtime.start(asked)).not.toHaveProperty("fetched");
  });
});
