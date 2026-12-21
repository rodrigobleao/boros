import { IsolationSchema, RUN_VERDICT_JSON_SCHEMA } from "@boros/application";
import { runRequest } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { environmentFor, optionsFor } from "./options.ts";

const isolation = IsolationSchema.parse({
  writablePaths: ["/caches/pnpm"],
  deniedReadPaths: ["/home/ana/.ssh", "/data/boros.db"],
  allowedDomains: ["registry.npmjs.org"],
});

const request = runRequest({
  path: "/data/workspaces/books",
  route: { runtime: "claude", model: "claude-sonnet-5-5", effort: "medium" },
  limits: { costUsd: 2, timeoutMs: 60_000 },
  isolation,
});

const parts = {
  abort: new AbortController(),
  environment: { PATH: "/usr/bin", HOME: "/home/ana" },
  guide: undefined,
  resume: undefined,
};

describe("how Claude Code is started for a run", () => {
  const options = optionsFor(request, parts);

  it("works in the workspace, with the model and the effort of the route, under the cost limit", () => {
    expect(options).toMatchObject({
      cwd: "/data/workspaces/books",
      model: "claude-sonnet-5-5",
      effort: "medium",
      maxBudgetUsd: 2,
      abortController: parts.abort,
    });
  });

  it("asks boros what it would ask a person, and nobody else", () => {
    expect(options.permissionMode).toBe("default");
    expect(options.allowedTools).toEqual(["Edit(*)", "Write(*)"]);
    expect(options.canUseTool).toBeTypeOf("function");
    expect(options.allowDangerouslySkipPermissions).toBeUndefined();
  });

  it("has the tools of a step of code, and no web, no subagent and no question", () => {
    expect(options.tools).toEqual(["Read", "Glob", "Grep", "Edit", "Write", "Bash"]);
  });

  it("holds every shell command in a sandbox that writes only in the workspace and where the policy adds", () => {
    expect(options.sandbox).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      filesystem: {
        allowWrite: ["/data/workspaces/books", "/caches/pnpm"],
        denyWrite: ["/data/workspaces/books/.git"],
        denyRead: ["/home/ana/.ssh", "/data/boros.db"],
      },
      network: { allowedDomains: ["registry.npmjs.org"], strictAllowlist: true },
    });
  });

  it("keeps the file tools inside the working folder and away from what no run may read", () => {
    expect(options.settings).toEqual({
      permissions: { blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true },
    });
    expect(options.disallowedTools).toEqual([
      "Read(//home/ana/.ssh)",
      "Read(//home/ana/.ssh/**)",
      "Read(//data/boros.db)",
      "Read(//data/boros.db/**)",
    ]);
  });

  it("loads no settings and no servers from the workspace, where a run could have planted them", () => {
    expect(options.settingSources).toEqual([]);
    expect(options.strictMcpConfig).toBe(true);
    expect(options.hooks).toBeUndefined();
    expect(options.mcpServers).toBeUndefined();
  });

  it("holds the agent to the report that boros reads", () => {
    expect(options.outputFormat).toEqual({ type: "json_schema", schema: RUN_VERDICT_JSON_SCHEMA });
  });

  it("starts a new session unless it is given one to pick up", () => {
    expect(options).not.toHaveProperty("resume");
    expect(optionsFor(request, { ...parts, resume: "session-a" }).resume).toBe("session-a");
  });

  it("hands over the guide of the repository after the prompt of Claude Code, when there is one", () => {
    expect(options.systemPrompt).toEqual({ type: "preset", preset: "claude_code" });
    expect(optionsFor(request, { ...parts, guide: "Run pnpm verify." }).systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: "Run pnpm verify.",
    });
  });

  it("leaves the model and the effort to Claude Code when the route names none", () => {
    const plain = optionsFor({ ...request, route: { runtime: "claude" } }, parts);
    expect(plain).not.toHaveProperty("model");
    expect(plain).not.toHaveProperty("effort");
  });
});

describe("what the agent sees of the environment of boros", () => {
  it("is what a program needs and what tells Claude Code how to reach its model, and nothing else", () => {
    const environment = environmentFor({
      PATH: "/usr/bin",
      HOME: "/home/ana",
      ANTHROPIC_API_KEY: "key",
      CLAUDE_CODE_USE_BEDROCK: "1",
      GITHUB_TOKEN: "do not pass on",
      DATABASE_URL: "do not pass on",
      CLAUDECODE: "1",
      NOT_SET: undefined,
    });
    expect(environment).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/ana",
      ANTHROPIC_API_KEY: "key",
      CLAUDE_CODE_USE_BEDROCK: "1",
    });
    expect(optionsFor(request, parts).env).toEqual({ PATH: "/usr/bin", HOME: "/home/ana" });
  });
});
