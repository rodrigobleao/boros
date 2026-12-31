import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { IsolationSchema, REVIEW_VERDICT_JSON_SCHEMA, RUN_VERDICT_JSON_SCHEMA } from "@boros/application";
import { runRequest } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { environmentFor, optionsFor } from "../options.ts";

const isolation = IsolationSchema.parse({
  protectedPaths: ["/data/repositories/books.git"],
  writablePaths: ["/caches/pnpm"],
  readablePaths: ["/home/ana/.nvm/versions/node/v24.5.0"],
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
  explainWhyNoCommandStarts: undefined,
  workingFolder: "/data/workspaces/books",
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
        denyWrite: ["/data/workspaces/books/.git", "/data/repositories/books.git"],
        denyRead: ["/home/ana/.ssh", "/data/boros.db"],
      },
      network: { allowedDomains: ["registry.npmjs.org"], strictAllowlist: true },
    });
  });

  it("lets its commands read, outside the workspace, what the isolation opens and what they may write", () => {
    expect(options.sandbox?.filesystem?.allowRead).toEqual([
      "/home/ana/.nvm/versions/node/v24.5.0",
      "/caches/pnpm",
    ]);
    const closed = optionsFor({ ...request, isolation: IsolationSchema.parse({}) }, parts);
    expect(closed.sandbox?.filesystem?.allowRead).toEqual([]);
    const twice = IsolationSchema.parse({ writablePaths: ["/caches"], readablePaths: ["/caches"] });
    expect(optionsFor({ ...request, isolation: twice }, parts).sandbox?.filesystem?.allowRead).toEqual([
      "/caches",
    ]);
  });

  it("keeps the ports of the machine closed to its commands, unless the isolation opens them", () => {
    expect(options.sandbox?.network).not.toHaveProperty("allowLocalBinding");
    const open = optionsFor({ ...request, isolation: { ...isolation, localPorts: true } }, parts);
    expect(open.sandbox?.network).toMatchObject({ allowLocalBinding: true, strictAllowlist: true });
  });

  it("keeps the file tools inside the working folder and away from what no run may read", () => {
    expect(options.settings).toEqual({
      autoContinueAtUsageLimit: false,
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

  it("holds the agent to the answer that the request asks for", () => {
    expect(options.outputFormat).toEqual({ type: "json_schema", schema: RUN_VERDICT_JSON_SCHEMA });
    const review = optionsFor({ ...request, answer: REVIEW_VERDICT_JSON_SCHEMA }, parts);
    expect(review.outputFormat).toEqual({ type: "json_schema", schema: REVIEW_VERDICT_JSON_SCHEMA });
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

  it("reads less on every turn in its lean variant: a short prompt, and no tools for searching", () => {
    const lean = { ...request, route: { ...request.route, variant: "lean" } };
    const bare = optionsFor(lean, parts);
    expect(bare.systemPrompt).toMatch(/^You are a software engineer working alone/);
    expect(bare.tools).toEqual(["Read", "Edit", "Write", "Bash"]);
    expect(optionsFor(lean, { ...parts, guide: "Run pnpm verify." }).systemPrompt).toMatch(
      /Say what you did plainly and briefly\.\n\nRun pnpm verify\.$/,
    );
    expect(bare.sandbox).toEqual(optionsFor(request, parts).sandbox);
    expect(bare.settings).toEqual(optionsFor(request, parts).settings);
  });

  it("leaves the model and the effort to Claude Code when the route names none", () => {
    const plain = optionsFor({ ...request, route: { runtime: "claude" } }, parts);
    expect(plain).not.toHaveProperty("model");
    expect(plain).not.toHaveProperty("effort");
  });
});

describe("what the agent sees of the environment of boros", () => {
  it("is what a program needs, what tells Claude Code how to reach its model and the marks of its job, and nothing else", () => {
    const environment = environmentFor({
      PATH: "/usr/bin",
      HOME: "/home/ana",
      ANTHROPIC_API_KEY: "key",
      CLAUDE_CODE_USE_BEDROCK: "1",
      BOROS_JOB_MARKS: "5f0c-run",
      BOROS_JOB_LEADER: "do not pass on",
      BOROS_JOB_SHARED_STOP: "do not pass on",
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
      BOROS_JOB_MARKS: "5f0c-run",
    });
    expect(optionsFor(request, parts).env).toEqual({ PATH: "/usr/bin", HOME: "/home/ana" });
  });
});

describe("the credentials of the model that are given through the environment", () => {
  const ordinary = { PATH: "/usr/bin", HOME: "/home/ana", CLAUDE_CODE_USE_BEDROCK: "1" };
  const credentials = {
    ANTHROPIC_API_KEY: "fake-anthropic-key",
    ANTHROPIC_AUTH_TOKEN: "fake-anthropic-token",
    CLAUDE_CODE_OAUTH_TOKEN: "fake-sign-in-token",
    AWS_ACCESS_KEY_ID: "fake-aws-id",
    AWS_SECRET_ACCESS_KEY: "fake-aws-secret",
    AWS_SESSION_TOKEN: "fake-aws-session",
    GOOGLE_APPLICATION_CREDENTIALS: "/fake/google.json",
  };
  const given = { ...parts, environment: { ...ordinary, ...credentials } };
  const lean = { ...request.route, variant: "lean" };

  function shellEnvironment({ env = {}, sandbox }: Options): Record<string, string | undefined> {
    const denied = sandbox?.credentials?.envVars?.filter(({ mode }) => mode === "deny") ?? [];
    return Object.fromEntries(
      Object.entries(env).filter(([variable]) => !denied.some(({ name }) => name === variable)),
    );
  }

  function variablesCarryingCredentials(environment: Record<string, string | undefined>): string[] {
    const secrets = Object.values(credentials);
    return Object.keys(environment).filter((name) =>
      secrets.some((secret) => environment[name]?.includes(secret)),
    );
  }

  it.each([
    ["writes", optionsFor(request, given)],
    ["only reads", optionsFor({ ...request, access: "read" }, given)],
    ["writes in the lean variant", optionsFor({ ...request, route: lean }, given)],
    ["only reads in the lean variant", optionsFor({ ...request, access: "read", route: lean }, given)],
    ["goes on from another session", optionsFor(request, { ...given, resume: "session-a" })],
  ])("reach the session of a run that %s, and not its shell", (_run, options) => {
    expect(options.env).toEqual({ ...ordinary, ...credentials });
    expect(variablesCarryingCredentials(shellEnvironment(options))).toEqual([]);
    expect(shellEnvironment(options)).toEqual(ordinary);
  });

  it("are kept from the shell also when the variables of the project bring them", () => {
    const project = { ...request, environment: { ...credentials, CI: "1" } };
    const options = optionsFor(project, { ...parts, environment: ordinary });
    expect(options.env).toEqual({ ...ordinary, ...credentials, CI: "1" });
    expect(variablesCarryingCredentials(shellEnvironment(options))).toEqual([]);
    expect(shellEnvironment(options)).toEqual({ ...ordinary, CI: "1" });
  });
});

describe("how Claude Code is started for a run that only reads, such as a review", () => {
  const reading = optionsFor({ ...request, access: "read" }, parts);

  it("has no tool that changes a file, and no rule that approves a change", () => {
    expect(reading.tools).toEqual(["Read", "Glob", "Grep", "Bash"]);
    expect(reading.allowedTools).toEqual([]);
    const lean = { ...request, access: "read" as const, route: { ...request.route, variant: "lean" } };
    expect(optionsFor(lean, parts).tools).toEqual(["Read", "Bash"]);
  });

  it("runs its commands in a sandbox that writes nowhere in the workspace, nor where the policy adds", () => {
    expect(reading.sandbox).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      filesystem: {
        allowWrite: [],
        denyWrite: ["/data/workspaces/books", "/data/repositories/books.git"],
        denyRead: ["/home/ana/.ssh", "/data/boros.db"],
      },
    });
  });

  it("lets its commands read what the isolation opens, as a run that writes does", () => {
    expect(reading.sandbox?.filesystem?.allowRead).toEqual([
      "/home/ana/.nvm/versions/node/v24.5.0",
      "/caches/pnpm",
    ]);
  });

  it("answers no to every change of a file that Claude Code would ask about", async () => {
    const asked = { signal: new AbortController().signal, toolUseID: "tool-1", requestId: "request-1" };
    const answer = await reading.canUseTool?.("Write", { file_path: "/data/workspaces/books/a.txt" }, asked);
    expect(answer).toMatchObject({ behavior: "deny", message: expect.stringContaining("only reads") });
  });
});

describe("a usage limit met inside a session", () => {
  const lean = { ...request.route, variant: "lean" };
  const research = { ...request, purpose: "research" as const, access: "web" as const };

  it.each([
    ["writes", request],
    ["only reads", { ...request, access: "read" as const }],
    ["reaches the web", research],
    ["writes in the lean variant", { ...request, route: lean }],
    ["only reads in the lean variant", { ...request, access: "read" as const, route: lean }],
    ["reaches the web in the lean variant", { ...research, route: lean }],
  ])("is not waited out there by a run that %s, whose folder limits stay", (_run, asked) => {
    expect(optionsFor(asked, parts).settings).toEqual({
      autoContinueAtUsageLimit: false,
      permissions: { blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true },
    });
  });
});

describe("the tools of a research run, which reaches the web", () => {
  const research = { ...request, purpose: "research" as const, access: "web" as const };
  const lean = { ...research, route: { ...research.route, variant: "lean" } };

  it.each([
    ["its route", research],
    ["the lean variant of its route", lean],
  ])("has the tools that search the web and fetch a page, and nothing else, in %s", (_variant, asked) => {
    expect(optionsFor(asked, parts).tools).toEqual(["WebSearch", "WebFetch"]);
  });
});
