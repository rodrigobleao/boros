import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema } from "@boros/application";
import { type ExecSpec, OUTPUT_FILE, runCommand } from "@boros/jobs";
import { afterAll, describe, expect, it } from "vitest";
import { sandboxFor } from "./sandbox.ts";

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
const wrap = sandboxFor(isolation);

let jobs = 0;
/** Runs a script with Node in the sandbox, as a gate would run a command. Answers how it ended and what it printed. */
async function sandboxed(script: string, ...args: string[]) {
  const dir = join(root, "jobs", `job-${++jobs}`);
  const spec: ExecSpec = {
    program: process.execPath,
    args: ["-e", script, ...args],
    cwd: workspace,
    env: { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "" },
    timeoutMs: 30_000,
  };
  const result = await runCommand(dir, wrap(spec, dir), 50);
  const output = existsSync(join(dir, OUTPUT_FILE)) ? readFileSync(join(dir, OUTPUT_FILE), "utf8") : "";
  return { result, output };
}

const write = (path: string) => `require("node:fs").writeFileSync(${JSON.stringify(path)}, "written")`;

/** The sandbox needs what the system offers for it. Where that is missing, these tests have nothing to prove. */
const probe = await sandboxed("process.exit(0)");
const available = probe.result?.exitCode === 0;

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

  it("gets its words as they were given, and ends with the exit code of the command", async () => {
    const script = "console.log(JSON.stringify(process.argv.slice(1))); process.exit(7)";
    const { result, output } = await sandboxed(script, "two words", 'a "quoted" one', "it's", "$HOME;ls");
    expect(result).toEqual({ exitCode: 7, timedOut: false });
    expect(output).toContain(JSON.stringify(["two words", 'a "quoted" one', "it's", "$HOME;ls"]));
  });
});
