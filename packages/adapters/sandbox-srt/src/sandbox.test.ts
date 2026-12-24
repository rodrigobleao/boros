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
import { holdCommandsInSandbox } from "./sandbox.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-sandbox-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const workspace = join(root, "workspace");
const outside = join(root, "outside");
const denied = join(root, "denied");
const cache = join(root, "cache");
for (const folder of [workspace, outside, denied, cache, join(cache, "project.git")]) mkdirSync(folder);
writeFileSync(join(denied, "key.txt"), "a secret key");

const repository = join(cache, "project.git");
const isolation = IsolationSchema.parse({
  deniedReadPaths: [denied],
  writablePaths: [cache],
  protectedPaths: [repository],
});
const wrap = holdCommandsInSandbox(isolation);
const wrapWithMachinePortsOpen = holdCommandsInSandbox({ ...isolation, localPorts: true });

let jobs = 0;
async function runNodeScriptHeldBy(by: ExecWrapper, script: string, ...args: string[]) {
  const dir = join(root, "jobs", `job-${++jobs}`);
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
const sandboxed = (script: string, ...args: string[]) => runNodeScriptHeldBy(wrap, script, ...args);
const withPorts = (script: string, ...args: string[]) =>
  runNodeScriptHeldBy(wrapWithMachinePortsOpen, script, ...args);

const write = (path: string) => `require("node:fs").writeFileSync(${JSON.stringify(path)}, "written")`;

const SANDBOX_HAS_OWN_NETWORK = process.platform === "linux";
const LOOPBACK = "127.0.0.1";
const EXIT_OF_SCRIPT_THAT_COULD_NOT_LISTEN = 3;
const EXIT_OF_SCRIPT_WHOSE_CALL_FAILED = 5;

const scriptCallingPortOfMachine = (port: number | string) =>
  `require("node:http").get({ host: "${LOOPBACK}", port: ${port} }, (answer) => process.exit(answer.statusCode === 200 ? 0 : 4)).on("error", () => process.exit(${EXIT_OF_SCRIPT_WHOSE_CALL_FAILED}))`;

const SCRIPT_SERVING_AND_CALLING_ITSELF = [
  'const server = require("node:http").createServer((_, answer) => answer.end("served"));',
  `server.on("error", () => process.exit(${EXIT_OF_SCRIPT_THAT_COULD_NOT_LISTEN}));`,
  `server.listen(0, "${LOOPBACK}", () => { ${scriptCallingPortOfMachine("server.address().port")} });`,
].join("\n");

const scriptServingOneCallNotingPort = (note: string) =>
  [
    'const server = require("node:http").createServer((_, answer) => answer.end("served from the sandbox", () => process.exit(0)));',
    `server.on("error", () => process.exit(${EXIT_OF_SCRIPT_THAT_COULD_NOT_LISTEN}));`,
    `server.listen(0, "${LOOPBACK}", () => require("node:fs").writeFileSync(${JSON.stringify(note)}, String(server.address().port)));`,
  ].join("\n");

function portOf(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("the server is not listening on a port");
  return address.port;
}

async function until<T>(read: () => T | undefined): Promise<T> {
  for (let tries = 0; tries < 400; tries++) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("waited too long");
}

const probeOfSandbox = await sandboxed("process.exit(0)");
const available = probeOfSandbox.result?.exitCode === 0;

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

  it("cannot reach a host that the isolation does not allow", async () => {
    const script = `fetch("https://example.com").then(() => process.exit(0), () => process.exit(9))`;
    expect((await sandboxed(script)).result?.exitCode).toBe(9);
  });

  it.skipIf(SANDBOX_HAS_OWN_NETWORK)("cannot listen on a port of this machine", async () => {
    expect((await sandboxed(SCRIPT_SERVING_AND_CALLING_ITSELF)).result?.exitCode).toBe(
      EXIT_OF_SCRIPT_THAT_COULD_NOT_LISTEN,
    );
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
    expect((await withPorts(SCRIPT_SERVING_AND_CALLING_ITSELF)).result).toEqual({
      exitCode: 0,
      timedOut: false,
    });
  });

  it("still reaches no host outside the machine, and still writes nowhere else", async () => {
    const script = `fetch("https://example.com").then(() => process.exit(0), () => process.exit(9))`;
    expect((await withPorts(script)).result?.exitCode).toBe(9);
    expect((await withPorts(write(join(outside, "by-port.txt")))).result?.exitCode).not.toBe(0);
    expect(existsSync(join(outside, "by-port.txt"))).toBe(false);
  });

  it.skipIf(SANDBOX_HAS_OWN_NETWORK)(
    "also reaches what listens on this machine outside the sandbox",
    async () => {
      const neighbour = createServer((_, response) => response.end("a service of the machine"));
      await new Promise<void>((resolve) => neighbour.listen(0, LOOPBACK, resolve));
      try {
        const call = scriptCallingPortOfMachine(portOf(neighbour));
        expect((await withPorts(call)).result?.exitCode).toBe(0);
        expect((await sandboxed(call)).result?.exitCode).toBe(EXIT_OF_SCRIPT_WHOSE_CALL_FAILED);
      } finally {
        await new Promise<void>((resolve) => neighbour.close(() => resolve()));
      }
    },
  );

  it.skipIf(SANDBOX_HAS_OWN_NETWORK)("is also called from outside the sandbox", async () => {
    const note = join(workspace, "port.txt");
    const serving = withPorts(scriptServingOneCallNotingPort(note));
    const port = await until(() => (existsSync(note) ? Number(readFileSync(note, "utf8")) : undefined));
    const answer = await fetch(`http://${LOOPBACK}:${port}`);
    expect(await answer.text()).toBe("served from the sandbox");
    expect((await serving).result).toEqual({ exitCode: 0, timedOut: false });
  });
});
