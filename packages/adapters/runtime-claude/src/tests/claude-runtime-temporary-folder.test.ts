import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runRequest } from "@boros/application/testing";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeRuntime } from "../claude-runtime.ts";
import { init, result, SESSION } from "../testing/messages.ts";
import { sessionsThatSay } from "../testing/sessions-that-say.ts";

const root = mkdtempSync(join(tmpdir(), "boros-claude-temporary-"));
const workspace = join(root, "workspace");
const folderOfFirstRun = join(root, "first-run");
const folderOfSecondRun = join(root, "second-run");
for (const folder of [workspace, folderOfFirstRun, folderOfSecondRun]) mkdirSync(folder);
afterEach(() => vi.unstubAllEnvs());
afterAll(() => rmSync(root, { recursive: true, force: true }));

const request = runRequest({
  path: workspace,
  route: { runtime: "claude" },
  brief: { opening: "The whole brief.", followUp: "Only the news." },
});

const NOT_FOUND = result({
  subtype: "error_during_execution",
  is_error: true,
  errors: ["No conversation found with session ID"],
  structured_output: undefined,
  modelUsage: {},
  total_cost_usd: 0,
});

async function leaveSessionOfFirstRun(): Promise<string> {
  const { startSession, started } = sessionsThatSay([init, result()]);
  const environment = { TMPDIR: folderOfFirstRun };
  const { session = "" } = await new ClaudeRuntime({ startSession, environment }).start(request);
  expect(started[0]?.options.env).toMatchObject({ CLAUDE_CODE_TMPDIR: folderOfFirstRun });
  return session;
}

async function goOnInSecondRun(...scripts: unknown[][]) {
  const session = await leaveSessionOfFirstRun();
  const { startSession, started } = sessionsThatSay(...scripts);
  const environment = { TMPDIR: folderOfSecondRun };
  await new ClaudeRuntime({ startSession, environment }).start({ ...request, session });
  return { session, started };
}

const OF_SECOND_RUN = { TMPDIR: folderOfSecondRun, CLAUDE_CODE_TMPDIR: folderOfSecondRun };

describe("the temporary folder of a run with Claude Code", () => {
  it("tells Claude Code where to make the temporary folder of its commands, which do not get its own", async () => {
    vi.stubEnv("TMPDIR", folderOfFirstRun);
    vi.stubEnv("CLAUDE_CODE_TMPDIR", "/tmp/of-machine");
    const { startSession, started } = sessionsThatSay([init, result()]);
    await new ClaudeRuntime({ startSession }).start(request);

    expect(started[0]?.options.env).toMatchObject({
      TMPDIR: folderOfFirstRun,
      CLAUDE_CODE_TMPDIR: folderOfFirstRun,
    });
  });

  it("is the one of the run that goes on, and nothing of the earlier one, in a session picked up", async () => {
    const { session, started } = await goOnInSecondRun([result()]);

    expect(started).toHaveLength(1);
    expect(started[0]?.options.resume).toBe(SESSION);
    expect(started[0]?.options.env).toStrictEqual(OF_SECOND_RUN);
    expect(JSON.stringify(started[0]?.options)).not.toContain(folderOfFirstRun);
    expect(session).not.toContain(folderOfFirstRun);
  });

  it("is the one of the run that goes on in the new session opened when the earlier one is not found", async () => {
    const { started } = await goOnInSecondRun([NOT_FOUND], [init, result()]);

    expect(started.map(({ options }) => options.resume)).toEqual([SESSION, undefined]);
    expect(started.map(({ options }) => options.env)).toStrictEqual([OF_SECOND_RUN, OF_SECOND_RUN]);
  });

  it("holds the folder that a research run stands in", async () => {
    vi.stubEnv("TMPDIR", folderOfSecondRun);
    const { startSession, started } = sessionsThatSay([init, result()]);
    const research = { ...request, purpose: "research", access: "web" } as const;
    await new ClaudeRuntime({ startSession }).start(research);

    expect(dirname(started[0]?.options.cwd ?? "")).toBe(folderOfSecondRun);
    expect(started[0]?.options.env).toMatchObject(OF_SECOND_RUN);
  });
});
