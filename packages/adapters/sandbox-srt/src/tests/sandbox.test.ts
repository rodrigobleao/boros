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
import type { ExecWrapper } from "@boros/jobs";
import { afterAll, describe, expect, it } from "vitest";
import { sandboxFor } from "../sandbox.ts";
import {
  runnerOfHeldCommands,
  scriptThatPrintsFile,
  scriptThatWritesFile,
} from "../testing/held-commands.ts";
import { requireSandboxWhereExpected, waitForEndingOfProbe } from "../testing/sandbox-expected.ts";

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
const repositoryOfTheRound = join(home, "shop.git");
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
  repositoryOfTheRound,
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

const isolationThatOpensNothingToWrite = IsolationSchema.parse({
  deniedReadPaths: [denied, keysInCache],
  readablePaths: [tools],
  protectedPaths: [repository, origin],
});
const isolation = { ...isolationThatOpensNothingToWrite, writablePaths: [cache] };
const round = { patch, repository: repositoryOfTheRound };
const wrap = sandboxFor(isolation, home)(round);
/** The same isolation, with the ports of the machine opened. */
const wrapOpen = sandboxFor({ ...isolation, localPorts: true }, home)(round);
const toldOfNoPatch = sandboxFor(isolation, home)({ repository: repositoryOfTheRound });
const namedByTheProject: ExecWrapper = (spec, dir) =>
  toldOfNoPatch({ ...spec, env: { ...spec.env, BOROS_PATCH: join(home, "notes.txt") } }, dir);

const runHeld = runnerOfHeldCommands(join(home, "jobs"), workspace);
const held = (by: ExecWrapper, script: string, ...args: string[]) =>
  runHeld(by, [process.execPath, "-e", script, ...args]);
const sandboxed = (script: string, ...args: string[]) => held(wrap, script, ...args);
const withPorts = (script: string, ...args: string[]) => held(wrapOpen, script, ...args);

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

const probe = await waitForEndingOfProbe(sandboxed("process.exit(0)"));
const available = requireSandboxWhereExpected(process.platform, process.env, probe);

describe.skipIf(!available)("a command in the sandbox", () => {
  it("writes in its working folder, in its own temporary folder and where the isolation adds", async () => {
    const script = [
      scriptThatWritesFile(join(workspace, "built.txt")),
      scriptThatWritesFile(join(cache, "stored.txt")),
      `require("node:fs").writeFileSync(require("node:path").join(process.env.TMPDIR, "scratch.txt"), "x")`,
    ].join(";");
    expect((await sandboxed(script)).result).toMatchObject({ exitCode: 0, timedOut: false });
    expect(readFileSync(join(workspace, "built.txt"), "utf8")).toBe("written");
    expect(readFileSync(join(cache, "stored.txt"), "utf8")).toBe("written");
  });

  it("cannot write anywhere else", async () => {
    const { result } = await sandboxed(scriptThatWritesFile(join(outside, "escaped.txt")));
    expect(result?.exitCode).not.toBe(0);
    expect(existsSync(join(outside, "escaped.txt"))).toBe(false);
  });

  it("cannot write the link between a workspace and its repository", async () => {
    const { result } = await sandboxed(scriptThatWritesFile(join(workspace, ".git")));
    expect(result?.exitCode).not.toBe(0);
    expect(existsSync(join(workspace, ".git"))).toBe(false);
  });

  it("cannot write what the isolation protects, also inside a folder that it may write", async () => {
    const { result } = await sandboxed(scriptThatWritesFile(join(repository, "HEAD")));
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
      scriptThatPrintsFile(join(workspace, "source.txt")),
      'const scratch = require("node:path").join(process.env.TMPDIR, "scratch.txt")',
      'require("node:fs").writeFileSync(scratch, "in its temporary folder;")',
      'process.stdout.write(require("node:fs").readFileSync(scratch, "utf8"))',
      scriptThatPrintsFile(join(tools, "tool.txt")),
      scriptThatPrintsFile(join(cache, "kept.txt")),
      scriptThatPrintsFile(patch),
    ].join(";");
    const { result, output } = await sandboxed(script);
    expect(result).toMatchObject({ exitCode: 0, timedOut: false });
    expect(output).toBe("a file of the workspace;in its temporary folder;a tool;a cached file;+a line;");
  });

  it("cannot read a file of the home that no list names", async () => {
    const { result, output } = await sandboxed(scriptThatPrintsFile(join(home, "notes.txt")));
    expect(result?.exitCode).not.toBe(0);
    expect(output).not.toContain("a note of the home");
  });

  it("cannot read a repository it is kept from, which nothing opens", async () => {
    const { result, output } = await sandboxed(scriptThatPrintsFile(join(origin, "HEAD")));
    expect(result?.exitCode).not.toBe(0);
    expect(output).not.toContain("refs/heads/main");
  });

  it("cannot read what the isolation denies inside a folder that it opens", async () => {
    const { result, output } = await sandboxed(scriptThatPrintsFile(join(keysInCache, "token.txt")));
    expect(result?.exitCode).not.toBe(0);
    expect(output).not.toContain("a token in the cache");
  });

  it("cannot write the patch that it reads", async () => {
    const { result } = await sandboxed(scriptThatWritesFile(patch));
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

  it("ends with 128 plus the number of the signal that ended the command, and prints nothing of its own", async () => {
    const endedBy = async (signal: string) => {
      const script = `process.kill(process.pid, "${signal}"); setTimeout(() => {}, 60000)`;
      const { result, output } = await sandboxed(script);
      return { result, output };
    };
    expect(await endedBy("SIGABRT")).toMatchObject({
      result: { exitCode: 134, timedOut: false },
      output: "",
    });
    expect(await endedBy("SIGTERM")).toMatchObject({
      result: { exitCode: 143, timedOut: false },
      output: "",
    });
  });

  it("prints nothing of its own when it is stopped at the time limit of a silent command", async () => {
    const limited: ExecWrapper = (spec, dir) => wrap({ ...spec, timeoutMs: 3_000 }, dir);
    const { result, output } = await held(limited, "setTimeout(() => {}, 60000)");
    expect(result).toMatchObject({ exitCode: null, timedOut: true });
    expect(output).toBe("");
  });

  it("gets its words as they were given, and ends with the exit code of the command", async () => {
    const script = "console.log(JSON.stringify(process.argv.slice(1))); process.exit(7)";
    const { result, output } = await sandboxed(script, "two words", 'a "quoted" one', "it's", "$HOME;ls");
    expect(result).toMatchObject({ exitCode: 7, timedOut: false });
    expect(output).toContain(JSON.stringify(["two words", 'a "quoted" one', "it's", "$HOME;ls"]));
  });
});

describe.skipIf(!available)("a command in a sandbox whose isolation opens the ports of the machine", () => {
  it("starts a server of its own and calls it, as the tests of many projects do", async () => {
    expect((await withPorts(SERVE_ITSELF)).result).toMatchObject({ exitCode: 0, timedOut: false });
  });

  it("still reaches no host outside the machine, and still writes nowhere else", async () => {
    const script = `fetch("https://example.com").then(() => process.exit(0), () => process.exit(9))`;
    expect((await withPorts(script)).result?.exitCode).toBe(9);
    const escaping = scriptThatWritesFile(join(outside, "by-port.txt"));
    expect((await withPorts(escaping)).result?.exitCode).not.toBe(0);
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
    expect((await serving).result).toMatchObject({ exitCode: 0, timedOut: false });
  });
});
