import { IsolationSchema } from "@boros/application";
import { runRequest } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { optionsFor } from "../options.ts";

const isolation = IsolationSchema.parse({
  protectedPaths: ["/data/repositories/books.git"],
  writablePaths: ["/caches/pnpm"],
  readablePaths: ["/opt/node"],
  deniedReadPaths: ["/home/ana/.ssh"],
  allowedDomains: ["registry.npmjs.org"],
});

const request = runRequest({
  path: "/data/workspaces/books",
  route: { runtime: "claude", model: "claude-sonnet-5-5" },
  isolation,
  environment: { DEPLOY_TOKEN: "project-secret" },
});

const parts = {
  abort: new AbortController(),
  environment: { PATH: "/usr/bin", HOME: "/home/ana" },
  guide: undefined,
  resume: undefined,
  explainWhyNoCommandStarts: undefined,
  workingFolder: "/data/workspaces/books",
};

const empty = { ...parts, workingFolder: "/tmp/boros-research-a1" };

describe("how Claude Code is started for a research run, which reaches the web", () => {
  const research = { ...request, purpose: "research" as const, access: "web" as const };

  it("has no rule that approves a call by itself, and asks boros of every call", () => {
    const options = optionsFor(research, empty);
    expect(options.allowedTools).toEqual([]);
    expect(options.permissionMode).toBe("default");
    expect(options.canUseTool).toBeTypeOf("function");
  });

  it("stands in the folder it is handed, with the variables of every session and none of the project", () => {
    const options = optionsFor(research, empty);
    expect(options.cwd).toBe("/tmp/boros-research-a1");
    expect(options.env).toEqual({ PATH: "/usr/bin", HOME: "/home/ana" });
    expect(JSON.stringify(options)).not.toContain("/data/workspaces/books");
    expect(optionsFor({ ...research, access: "read" }, parts).env).toMatchObject({
      DEPLOY_TOKEN: "project-secret",
    });
  });

  it("loads no settings, hooks or servers", () => {
    const options = optionsFor(research, empty);
    expect(options.settingSources).toEqual([]);
    expect(options.strictMcpConfig).toBe(true);
    expect(options.hooks).toBeUndefined();
    expect(options.mcpServers).toBeUndefined();
  });

  it("has a sandbox that opens nothing of the isolation to read or write, and no host it does not list", () => {
    expect(optionsFor(research, empty).sandbox).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      filesystem: {
        allowWrite: [],
        allowRead: [],
        denyWrite: ["/tmp/boros-research-a1", "/data/repositories/books.git"],
        denyRead: ["/home/ana/.ssh"],
      },
      network: { allowedDomains: ["registry.npmjs.org"], strictAllowlist: true },
    });
    expect(optionsFor(research, empty).disallowedTools).toEqual([
      "Read(//home/ana/.ssh)",
      "Read(//home/ana/.ssh/**)",
    ]);
    expect(optionsFor({ ...research, access: "read" }, parts).sandbox?.filesystem?.allowRead).toEqual([
      "/opt/node",
      "/caches/pnpm",
    ]);
    const closed = optionsFor({ ...research, isolation: IsolationSchema.parse({}) }, empty);
    expect(closed.sandbox?.network?.allowedDomains).toEqual([]);
  });

  it("denies the key file of the model that boros names, found from its own folder, and none of the project", () => {
    const environment = { GOOGLE_APPLICATION_CREDENTIALS: "keys/google.json" };
    const project = { GOOGLE_APPLICATION_CREDENTIALS: "/keys/project.json" };
    const { sandbox } = optionsFor({ ...research, environment: project }, { ...empty, environment });
    const file = "/tmp/boros-research-a1/keys/google.json";
    expect(sandbox?.credentials?.files).toEqual([{ path: file, mode: "deny" }]);
    expect(sandbox?.filesystem?.denyRead).toEqual(["/home/ana/.ssh", file]);
  });

  it("refuses a shell command and a change of a file, saying why", async () => {
    const asked = { signal: new AbortController().signal, toolUseID: "tool-1", requestId: "request-1" };
    const ask = optionsFor(research, empty).canUseTool;
    const webOnly = {
      behavior: "deny",
      message: expect.stringContaining("reaches the web and nothing else"),
    };
    expect(await ask?.("Bash", { command: "env" }, asked)).toMatchObject(webOnly);
    expect(await ask?.("Write", { file_path: "/data/workspaces/books/a.txt" }, asked)).toMatchObject(webOnly);
    expect(await ask?.("WebFetch", { url: "https://example.com" }, asked)).toEqual({ behavior: "allow" });
  });

  it.each([
    ["writes", request],
    ["only reads", { ...request, access: "read" as const }],
    ["writes in the lean variant", { ...request, route: { ...request.route, variant: "lean" } }],
  ])("gives no web tool to a run that %s", (_run, asked) => {
    expect(optionsFor(asked, parts).tools).not.toContain("WebSearch");
    expect(optionsFor(asked, parts).tools).not.toContain("WebFetch");
  });
});
