import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunReport } from "@boros/application";
import { runRequest } from "@boros/application/testing";
import { NO_USAGE } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { ClaudeRuntime } from "../claude-runtime.ts";
import { writeSessionRef } from "../session-ref.ts";
import { assistant, init, result, SESSION, totals } from "../testing/messages.ts";
import { sessionsThatSay } from "../testing/sessions-that-say.ts";

const workspace = mkdtempSync(join(tmpdir(), "boros-claude-said-"));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

const request = runRequest({
  path: workspace,
  route: { runtime: "claude" },
  brief: { opening: "The whole brief.", followUp: "Only the news." },
});

const NOTHING_CONSUMED = "~0~0~0~0~0";
const goneSession = result({
  subtype: "error_during_execution",
  is_error: true,
  errors: ["No conversation found with session ID"],
  structured_output: undefined,
  modelUsage: {},
  total_cost_usd: 0,
});

type Heard = { readonly said: string[]; readonly report: RunReport; readonly told: string[] };

async function runThatSays(scripts: unknown[][], session?: string): Promise<Heard> {
  const { startSession, started } = sessionsThatSay(...scripts);
  const said: string[] = [];
  const asked = session === undefined ? request : { ...request, session };
  const { signal } = new AbortController();
  const report = await new ClaudeRuntime({ startSession }).start(asked, signal, (each) => said.push(each));
  return { said, report, told: started.map(({ told }) => told) };
}

describe("the session that a run with Claude Code says it works in", () => {
  it("is said once, with nothing consumed before it, from the first message that carries its id", async () => {
    const withoutId = { type: "system", subtype: "status" };
    const { said } = await runThatSays([[withoutId, assistant("I look."), init, result()]]);
    expect(said).toEqual([`${SESSION}${NOTHING_CONSUMED}`]);
  });

  it("is not said from a message whose id is empty", async () => {
    const { said, report } = await runThatSays([[{ ...init, session_id: "" }, result({ session_id: "" })]]);
    expect(said).toEqual([]);
    expect(report).not.toHaveProperty("session");
  });

  it("is said before the message after the one that carries it is heard", async () => {
    const order: string[] = [];
    async function* messages(): AsyncGenerator<unknown> {
      yield init;
      order.push("the next message");
      yield result();
    }
    const startSession = () =>
      Object.assign(messages(), { interrupt: async () => undefined, close: () => {} });
    const { signal } = new AbortController();
    await new ClaudeRuntime({ startSession }).start(request, signal, () => order.push("the session"));
    expect(order).toEqual(["the session", "the next message"]);
  });

  it("is said again when Claude Code goes on under another id, which is the one of the report", async () => {
    const { said, report } = await runThatSays([[init, result({ session_id: "another" })]]);
    expect(said).toEqual([`${SESSION}${NOTHING_CONSUMED}`, `another${NOTHING_CONSUMED}`]);
    expect(report.session?.startsWith("another~1200~")).toBe(true);
  });

  it("is said with what it had consumed before the run that picked it up", async () => {
    const before = `${SESSION}~1000~0~0~500~10~400~0~0~200~4`;
    expect((await runThatSays([[init, result()]], before)).said).toEqual([before]);
  });

  it("is the new one after one that is gone, which is told the opening of the brief", async () => {
    const gone = { ...goneSession, session_id: "gone" };
    const { said, told, report } = await runThatSays([[gone], [init, result()]], "gone~10~0~0~5~1");
    expect(said).toEqual(["gone~10~0~0~5~1", `${SESSION}${NOTHING_CONSUMED}`]);
    expect(told).toEqual(["Only the news.", "The whole brief."]);
    expect(report.ending.kind).toBe("answered");
    expect(report.usage).toMatchObject({ inputTokens: 1_200, outputTokens: 800 });
  });
});

describe("what is charged to a run that picks up the session of a lost start", () => {
  const totalsOnceOver = { modelUsage: totals(1_500, 0, 0, 900), total_cost_usd: 0.03 };

  it("is all that the session consumed, when the lost start had begun it", async () => {
    const { said } = await runThatSays([[init, result()]]);
    const { report } = await runThatSays([[init, result(totalsOnceOver)]], said[0]);
    expect(report.usage).toMatchObject({ inputTokens: 1_500, outputTokens: 900, costMicroUsd: 30_000 });
  });

  it("is what came after the last run that left a report, with the part of the lost start and once", async () => {
    const reported = writeSessionRef({
      id: SESSION,
      totals: { ...NO_USAGE, inputTokens: 1_000, outputTokens: 500, costMicroUsd: 10_000 },
    });
    const first = await runThatSays([[init, result()]], reported);
    const second = await runThatSays([[init, result()]], first.said[0]);
    const { report } = await runThatSays([[init, result(totalsOnceOver)]], second.said[0]);
    expect(report.usage).toMatchObject({ inputTokens: 500, outputTokens: 400, costMicroUsd: 20_000 });
  });
});
