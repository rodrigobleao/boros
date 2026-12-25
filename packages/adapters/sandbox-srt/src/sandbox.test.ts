import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema } from "@boros/application";
import { type ExecSpec, type ExecWrapper, OUTPUT_FILE, runCommand } from "@boros/jobs";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { sandboxFor, sandboxWorks } from "./sandbox.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-sandbox-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const home = join(root, "home");
const workspace = join(home, "workspace");
const outside = join(root, "outside");
const denied = join(home, "denied");
const cache = join(home, "cache");
const keysInCache = join(cache, "keys");
const tools = join(home, "tools");
const repository = join(cache, "project.git");
const origin = join(home, "origin.git");
const patch = join(home, "workspaces", "stream-1.patch");
const folders = [
  workspace,
  outside,
  denied,
  cache,
  keysInCache,
  tools,
  repository,
  origin,
  join(home, "workspaces"),
];
for (const folder of folders) mkdirSync(folder, { recursive: true });
writeFileSync(join(denied, "key.txt"), "a secret key");
writeFileSync(join(home, "notes.txt"), "a note of the home");
writeFileSync(join(keysInCache, "token.txt"), "a token in the cache");
writeFileSync(join(tools, "tool.txt"), "a tool;");
writeFileSync(join(cache, "kept.txt"), "a cached file;");
writeFileSync(join(origin, "HEAD"), "ref: refs/heads/main");
writeFileSync(join(workspace, "source.txt"), "a file of the workspace;");
writeFileSync(patch, "+a line;");

const isolation = IsolationSchema.parse({
  deniedReadPaths: [denied, keysInCache],
  readablePaths: [tools],
  writablePaths: [cache],
  protectedPaths: [repository, origin],
});
const wrap = sandboxFor(isolation, home)({ patch });
/** The same isolation, with the ports of the machine opened. */
const wrapOpen = sandboxFor({ ...isolation, localPorts: true }, home)({ patch });
const toldOfNoPatch = sandboxFor(isolation, home)({});
const namedByTheProject: ExecWrapper = (spec, dir) =>
  toldOfNoPatch({ ...spec, env: { ...spec.env, BOROS_PATCH: join(home, "notes.txt") } }, dir);

let jobs = 0;
/** Runs a script with Node in a sandbox, as a gate would run a command. Answers how it ended and what it printed. */
async function held(by: ExecWrapper, script: string, ...args: string[]) {
  const dir = join(home, "jobs", `job-${++jobs}`);
  const spec: ExecSpec = {
    program: process.execPath,
    args: ["-e", script, ...args],
    cwd: workspace,
    env: { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "" },
    timeoutMs: 30_000,
  };
  const result = await runCommand(dir, by(spec, dir), 50);
  const output = existsSync(join(dir, OUTPUT_FILE)) ? readFileSync(join(dir, OUTPUT_FILE), "utf8") : "";
  return { result, output };
}
const sandboxed = (script: string, ...args: string[]) => held(wrap, script, ...args);
const withPorts = (script: string, ...args: string[]) => held(wrapOpen, script, ...args);

const readOut = (path: string) =>
  `process.stdout.write(require("node:fs").readFileSync(${JSON.stringify(path)}, "utf8"))`;
const write = (path: string) => `require("node:fs").writeFileSync(${JSON.stringify(path)}, "written")`;

const ON_LINUX = process.platform === "linux";
const LOOPBACK = "127.0.0.1";
/** How the scripts below end when they could not listen, and when their call was not answered. */
const COULD_NOT_LISTEN = 3;
const COULD_NOT_CALL = 5;
const NOT_TOLD = 6;

/** A script that calls a port of this machine, and ends well when the call was answered. */
const callTo = (port: number | string) =>
  `require("node:http").get({ host: "${LOOPBACK}", port: ${port} }, (answer) => process.exit(answer.statusCode === 200 ? 0 : 4)).on("error", () => process.exit(${COULD_NOT_CALL}))`;

/** A script that listens on a port of this machine and calls itself there. */
const SERVE_ITSELF = [
  'const server = require("node:http").createServer((_, answer) => answer.end("served"));',
  `server.on("error", () => process.exit(${COULD_NOT_LISTEN}));`,
  `server.listen(0, "${LOOPBACK}", () => { ${callTo("server.address().port")} });`,
].join("\n");

/** A script that listens, writes down where, answers one call and ends. */
const serveOnce = (note: string) =>
  [
    'const server = require("node:http").createServer((_, answer) => answer.end("served from the sandbox", () => process.exit(0)));',
    `server.on("error", () => process.exit(${COULD_NOT_LISTEN}));`,
    `server.listen(0, "${LOOPBACK}", () => require("node:fs").writeFileSync(${JSON.stringify(note)}, String(server.address().port)));`,
  ].join("\n");

function portOf(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("the server is not listening on a port");
  return address.port;
}

/** Waits for a value that something else is about to leave. */
async function until<T>(read: () => T | undefined): Promise<T> {
  for (let tries = 0; tries < 400; tries++) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("waited too long");
}

/** The sandbox needs what the system offers for it. Where that is missing, these tests have nothing to prove. */
const probe = await sandboxed("process.exit(0)");
const available = probe.result?.exitCode === 0;

describe("whether this machine can hold a command in the sandbox", () => {
  it("is asked by a command in the folder of the probe, which is also the only home that it closes", async () => {
    const scratch = join(root, "probe");
    expect(await sandboxWorks(scratch, isolation)).toBe(available);
    const asked = z.object({ filesystem: z.object({ denyRead: z.array(z.string()) }) });
    const { filesystem } = asked.parse(JSON.parse(readFileSync(join(scratch, "sandbox.json"), "utf8")));
    expect(filesystem.denyRead).toEqual([scratch, denied, keysInCache]);
  });
});

describe.skipIf(!available)("a command in the sandbox", () => {
  it("writes in its working folder, in its own temporary folder and where the isolation adds", async () => {
    const script = [
      write(join(workspace, "built.txt")),
      write(join(cache, "stored.txt")),
      `require("node:fs").writeFileSync(require("node:path").join(process.env.TMPDIR, "scratch.txt"), "x")`,
    ].join(";");
    expect((await sandboxed(script)).result).toEqual({ exitCode: 0, timedOut: false });
    expect(readFileSync(join(workspace, "built.txt"), "utf8")).toBe("written");
    expect(readFileSync(join(cache, "stored.txt"), "utf8")).toBe("written");
  });

  it("cannot write anywhere else", async () => {
    const { result } = await sandboxed(write(join(outside, "escaped.txt")));
    expect(result?.exitCode).not.toBe(0);
    expect(existsSync(join(outside, "escaped.txt"))).toBe(false);
  });

  it("cannot write the link between a workspace and its repository", async () => {
    const { result } = await sandboxed(write(join(workspace, ".git")));
    expect(result?.exitCode).not.toBe(0);
    expect(existsSync(join(workspace, ".git"))).toBe(false);
  });

  it("cannot write what the isolation protects, also inside a folder that it may write", async () => {
    const { result } = await sandboxed(write(join(repository, "HEAD")));
    expect(result?.exitCode).not.toBe(0);
    expect(existsSync(join(repository, "HEAD"))).toBe(false);
  });

  it("cannot read what the isolation denies", async () => {
    const script = `console.log(require("node:fs").readFileSync(${JSON.stringify(join(denied, "key.txt"))}, "utf8"))`;
    const { result, output } = await sandboxed(script);
    expect(result?.exitCode).not.toBe(0);
    expect(output).not.toContain("a secret key");
  });

  it("reads in the home its workspace, its temporary folder, what the isolation opens and its patch", async () => {
    const script = [
      readOut(join(workspace, "source.txt")),
      'const scratch = require("node:path").join(process.env.TMPDIR, "scratch.txt")',
      'require("node:fs").writeFileSync(scratch, "in its temporary folder;")',
      'process.stdout.write(require("node:fs").readFileSync(scratch, "utf8"))',
      readOut(join(tools, "tool.txt")),
      readOut(join(cache, "kept.txt")),
      readOut(patch),
    ].join(";");
    const { result, output } = await sandboxed(script);
    expect(result).toEqual({ exitCode: 0, timedOut: false });
    expect(output).toBe("a file of the workspace;in its temporary folder;a tool;a cached file;+a line;");
  });

  it("cannot read a file of the home that no list names", async () => {
    const { result, output } = await sandboxed(readOut(join(home, "notes.txt")));
    expect(result?.exitCode).not.toBe(0);
    expect(output).not.toContain("a note of the home");
  });

  it("cannot read a repository it is kept from, which nothing opens", async () => {
    const { result, output } = await sandboxed(readOut(join(origin, "HEAD")));
    expect(result?.exitCode).not.toBe(0);
    expect(output).not.toContain("refs/heads/main");
  });

  it("cannot read what the isolation denies inside a folder that it opens", async () => {
    const { result, output } = await sandboxed(readOut(join(keysInCache, "token.txt")));
    expect(result?.exitCode).not.toBe(0);
    expect(output).not.toContain("a token in the cache");
  });

  it("cannot write the patch that it reads", async () => {
    const { result } = await sandboxed(write(patch));
    expect(result?.exitCode).not.toBe(0);
    expect(readFileSync(patch, "utf8")).toBe("+a line;");
  });

  it("is opened no patch that a variable of the project names", async () => {
    const script = [
      `if (process.env.BOROS_PATCH !== ${JSON.stringify(join(home, "notes.txt"))}) process.exit(${NOT_TOLD})`,
      'process.stdout.write(require("node:fs").readFileSync(process.env.BOROS_PATCH, "utf8"))',
    ].join(";");
    const { result, output } = await held(namedByTheProject, script);
    expect(result?.exitCode).not.toBe(0);
    expect(result?.exitCode).not.toBe(NOT_TOLD);
    expect(output).not.toContain("a note of the home");
  });

  it("cannot reach a host that the isolation does not allow", async () => {
    const script = `fetch("https://example.com").then(() => process.exit(0), () => process.exit(9))`;
    expect((await sandboxed(script)).result?.exitCode).toBe(9);
  });

  // On Linux a sandbox has a network of its own, where a port is always there to use.
  it.skipIf(ON_LINUX)("cannot listen on a port of this machine", async () => {
    expect((await sandboxed(SERVE_ITSELF)).result?.exitCode).toBe(COULD_NOT_LISTEN);
  });

  it("gets its words as they were given, and ends with the exit code of the command", async () => {
    const script = "console.log(JSON.stringify(process.argv.slice(1))); process.exit(7)";
    const { result, output } = await sandboxed(script, "two words", 'a "quoted" one', "it's", "$HOME;ls");
    expect(result).toEqual({ exitCode: 7, timedOut: false });
    expect(output).toContain(JSON.stringify(["two words", 'a "quoted" one', "it's", "$HOME;ls"]));
  });
});

describe.skipIf(!available)("a command in a sandbox whose isolation opens the ports of the machine", () => {
  it("starts a server of its own and calls it, as the tests of many projects do", async () => {
    expect((await withPorts(SERVE_ITSELF)).result).toEqual({ exitCode: 0, timedOut: false });
  });

  it("still reaches no host outside the machine, and still writes nowhere else", async () => {
    const script = `fetch("https://example.com").then(() => process.exit(0), () => process.exit(9))`;
    expect((await withPorts(script)).result?.exitCode).toBe(9);
    expect((await withPorts(write(join(outside, "by-port.txt")))).result?.exitCode).not.toBe(0);
    expect(existsSync(join(outside, "by-port.txt"))).toBe(false);
  });

  // The price of opening the ports where a sandbox has no network of its own, which is what the
  // warning in the isolation is about. On Linux it has one, and neither test applies.
  it.skipIf(ON_LINUX)("also reaches what listens on this machine outside the sandbox", async () => {
    const neighbour = createServer((_, response) => response.end("a service of the machine"));
    await new Promise<void>((resolve) => neighbour.listen(0, LOOPBACK, resolve));
    try {
      const call = callTo(portOf(neighbour));
      expect((await withPorts(call)).result?.exitCode).toBe(0);
      expect((await sandboxed(call)).result?.exitCode).toBe(COULD_NOT_CALL);
    } finally {
      await new Promise<void>((resolve) => neighbour.close(() => resolve()));
    }
  });

  it.skipIf(ON_LINUX)("is also called from outside the sandbox", async () => {
    const note = join(workspace, "port.txt");
    const serving = withPorts(serveOnce(note));
    const port = await until(() => (existsSync(note) ? Number(readFileSync(note, "utf8")) : undefined));
    const answer = await fetch(`http://${LOOPBACK}:${port}`);
    expect(await answer.text()).toBe("served from the sandbox");
    expect((await serving).result).toEqual({ exitCode: 0, timedOut: false });
  });
});
