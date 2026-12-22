import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { IsolationSchema } from "@boros/application";
import { describeAgentRuntime, runRequest } from "@boros/application/testing";
import { afterAll, describe, expect, it } from "vitest";
import { argumentsFor, environmentFor } from "./args.ts";
import { CodexRuntime } from "./codex-runtime.ts";
import { CodexObserver, isUsageLimit, retryInstant } from "./events.ts";

const workspace = realpathSync(mkdtempSync(join(tmpdir(), "boros-codex-test-")));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

const FAKE = fileURLToPath(new URL("./testing/fake-codex.ts", import.meta.url));
const log = join(workspace, "calls.jsonl");

/** A runtime whose Codex is the stand-in, with only the search path of this machine around it. */
const runtime = new CodexRuntime({
  program: process.execPath,
  leadingArgs: [FAKE],
  environment: { PATH: process.env["PATH"] },
});

const request = (behavior: string, parts: Parameters<typeof runRequest>[0] | object = {}) =>
  runRequest({
    path: workspace,
    route: { runtime: "codex", model: "gpt-astra", effort: "high" },
    brief: { opening: "The whole brief.", followUp: "Only the news." },
    environment: { FAKE_CODEX: behavior, FAKE_CODEX_LOG: log },
    ...parts,
  });

/** What the stand-in was called with, the last time it ran. */
function lastCall(): { args: string[]; prompt: string; cwd: string; schema: unknown } {
  const lines = readFileSync(log, "utf8").trim().split("\n");
  return JSON.parse(lines.at(-1) ?? "{}");
}

/** The limit message of Codex, as it was seen on its output on 21 December 2026. */
const LIMIT =
  "You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 26th, 2026 10:50 PM.";

describeAgentRuntime("the Codex runtime", () => ({
  runtime,
  request: (id) => runRequest({ path: workspace, id, environment: { FAKE_CODEX: "done" } }),
}));

describe("a run with Codex", () => {
  it("gives the brief on the standard input, in the workspace, and reports the answer of the agent", async () => {
    const report = await runtime.start(request("done"));

    expect(report.ending).toEqual({
      kind: "answered",
      answer: { status: "done", summary: "Added the model and its test." },
    });
    expect(report.session).toBe("01a29aca-7afe-7ea2-97be-53bae4e84d81");
    expect(lastCall()).toMatchObject({ prompt: "The whole brief.", cwd: workspace });
  });

  it("counts the tokens read from the cache apart from the others, and says that it knows no cost", async () => {
    const { usage } = await runtime.start(request("done"));
    expect(usage).toMatchObject({
      inputTokens: 3_000,
      cacheReadTokens: 9_000,
      cacheWriteTokens: 0,
      outputTokens: 700,
      costMicroUsd: 0,
      turns: 1,
    });
  });

  it("hands on what the agent answered as it is: what the answer means is not for the runtime to say", async () => {
    expect((await runtime.start(request("blocked"))).ending).toEqual({
      kind: "answered",
      answer: { status: "blocked", summary: "The schema file is missing." },
    });
  });

  it("holds the answer of the agent to the schema that the request asks for", async () => {
    const answer = { type: "object", properties: { verdict: { type: "string" } }, required: ["verdict"] };
    await runtime.start(request("done", { answer }));
    expect(lastCall().schema).toEqual(answer);
  });

  it("fails the run when the agent answered nothing that can be read", async () => {
    expect((await runtime.start(request("prose"))).ending).toEqual({
      kind: "failed",
      why: "The agent ended without the answer that was asked. I think it is done.",
    });
  });

  it("reads the answer from what the agent last wrote when Codex left no file with it", async () => {
    expect((await runtime.start(request("no-answer-file"))).ending.kind).toBe("answered");
  });

  it("is put off until the instant Codex names when the plan is out of quota", async () => {
    const report = await runtime.start(request("limit"));
    expect(report.ending).toEqual({
      kind: "postponed",
      why: "Codex is out of quota.",
      until: new Date(2026, 11, 26, 22, 50).getTime(),
    });
  });

  it("picks up the session of the run before and tells it only the news", async () => {
    const report = await runtime.start(request("done", { session: "earlier-session" }));

    expect(report.session).toBe("earlier-session");
    expect(lastCall().args.slice(0, 3)).toEqual(["exec", "resume", "earlier-session"]);
    expect(lastCall().prompt).toBe("Only the news.");
  });

  it("starts over in a new session, told everything, when the session could not be picked up", async () => {
    const report = await runtime.start(request("lost-session", { session: "gone-session" }));

    expect(report.ending.kind).toBe("answered");
    expect(lastCall().args[1]).not.toBe("resume");
    expect(lastCall().prompt).toBe("The whole brief.");
  });

  it("asks Codex to end when it is told to stop, and still counts what it consumed", async () => {
    const stop = new AbortController();
    const ready = `${log}.ready`;
    rmSync(ready, { force: true });
    const running = runtime.start(request("hang"), stop.signal);
    // Codex is told to stop once it is at work, however long this machine took to start it.
    for (let tries = 0; tries < 400 && !existsSync(ready); tries++) await sleep(25);
    stop.abort();
    const report = await running;

    expect(report.ending.kind).toBe("failed");
    expect(report.usage).toMatchObject({ inputTokens: 500, cacheReadTokens: 400, outputTokens: 30 });
  });

  it("fails the run, saying so, when Codex is not installed", async () => {
    const missing = new CodexRuntime({
      program: "no-such-codex-here",
      environment: { PATH: process.env["PATH"] },
    });
    const report = await missing.start(request("done"));
    expect(report.ending).toMatchObject({
      kind: "failed",
      why: expect.stringContaining("could not be started"),
    });
  });
});

describe("how Codex is called for a run", () => {
  const isolation = IsolationSchema.parse({ writablePaths: ["/caches/pnpm"] });
  const files = { schema: "/scratch/schema.json", answer: "/scratch/answer.json" };
  const asked = request("done", { isolation });

  it("never asks a person, holds its commands in its own sandbox and loads no settings of the user", () => {
    const args = argumentsFor(asked, files, undefined);
    expect(args.slice(0, 2)).toEqual(["exec", "--json"]);
    expect(args).toEqual(
      expect.arrayContaining(["--ignore-user-config", "--ignore-rules", 'approval_policy="never"']),
    );
    expect(args).toContain('sandbox_mode="workspace-write"');
    expect(args).toContain("sandbox_workspace_write.network_access=false");
    expect(args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
  });

  it("works in the workspace, may write where the isolation adds, with the model and effort of the route", () => {
    const args = argumentsFor(asked, files, undefined).join(" ");
    expect(args).toContain(`-C ${workspace} --add-dir /caches/pnpm`);
    expect(args).toContain('-c model_reasoning_effort="high" -m gpt-astra');
    expect(args.endsWith("--output-schema /scratch/schema.json -o /scratch/answer.json -")).toBe(true);
  });

  it("lets a run that only reads write nowhere", () => {
    const args = argumentsFor(request("done", { isolation, access: "read" }), files, undefined);
    expect(args).toContain('sandbox_mode="read-only"');
    expect(args).not.toContain('sandbox_mode="workspace-write"');
    expect(args).not.toContain("--add-dir");
  });

  it("leaves the folder and the extra folders to the session when it picks one up", () => {
    const args = argumentsFor(asked, files, "earlier-session");
    expect(args.slice(0, 3)).toEqual(["exec", "resume", "earlier-session"]);
    expect(args).not.toContain("-C");
    expect(args).not.toContain("--add-dir");
  });

  it("passes on what a program needs and where Codex keeps its sign-in, plus the variables of the project", () => {
    const all = { PATH: "/usr/bin", CODEX_HOME: "/home/ana/.codex", GITHUB_TOKEN: "do not pass on" };
    expect(environmentFor(all, { STORE_DIR: "/caches" })).toEqual({
      PATH: "/usr/bin",
      CODEX_HOME: "/home/ana/.codex",
      STORE_DIR: "/caches",
    });
  });
});

describe("the refusal of Codex for quota", () => {
  it("is recognized at the start of an error of the service, and nowhere else", () => {
    expect(isUsageLimit(LIMIT)).toBe(true);
    expect(isUsageLimit("error: usage_limit_exceeded")).toBe(true);
    expect(isUsageLimit(`The log of the last run says: ${LIMIT}`)).toBe(false);
  });

  it("gives the instant to try again, on the clock of this machine, when it names one", () => {
    expect(retryInstant(LIMIT)).toBe(new Date(2026, 11, 26, 22, 50).getTime());
    expect(retryInstant("try again at Jan 3rd, 2027 9:05 AM.")).toBe(new Date(2027, 0, 3, 9, 5).getTime());
    expect(retryInstant("try again at Jan 3rd, 2027 12:05 AM.")).toBe(new Date(2027, 0, 3, 0, 5).getTime());
    expect(retryInstant("You’ve hit your usage limit.")).toBeUndefined();
  });

  it("does not put off a run whose agent only quotes the refusal in its answer", () => {
    const observer = new CodexObserver(undefined);
    const answer = JSON.stringify({ status: "done", summary: LIMIT });
    observer.see(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: answer } }));
    observer.see("not a line of JSON");
    expect(observer.report(answer, 0, 10).ending.kind).toBe("answered");
  });
});
