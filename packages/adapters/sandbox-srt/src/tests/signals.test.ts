import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema } from "@boros/application";
import { afterAll, describe, expect, it } from "vitest";
import { sandboxFor } from "../sandbox.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-sandbox-signals-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const repository = join(root, "shop.git");

const SHELL_THE_RUNTIME_GIVES_ITS_COMMAND = "bash";

let jobs = 0;
function endOfCommandGivenToRuntime(script: string) {
  const dir = join(root, `job-${++jobs}`);
  mkdirSync(dir);
  const spec = { program: process.execPath, args: ["-e", script], cwd: root, env: {}, timeoutMs: 1_000 };
  const { args } = sandboxFor(IsolationSchema.parse({}), root)({ repository })(spec, dir);
  const command = args.at(-1) ?? "";
  const { status, signal, stdout, stderr } = spawnSync(SHELL_THE_RUNTIME_GIVES_ITS_COMMAND, ["-c", command], {
    cwd: root,
    encoding: "utf8",
  });
  return { status, signal, stdout, stderr };
}

describe("the ends of a command by a signal", () => {
  it("are given to the runtime as an exit code, whatever the signal", () => {
    const ended = (["SIGTERM", "SIGINT", "SIGKILL", "SIGABRT", "SIGSEGV"] as const).map((name) => ({
      name,
      ...endOfCommandGivenToRuntime(`process.kill(process.pid, "${name}"); setTimeout(() => {}, 60000)`),
    }));
    const byExitCode = { signal: null, stdout: "", stderr: "" };
    expect(ended).toEqual([
      { name: "SIGTERM", status: 143, ...byExitCode },
      { name: "SIGINT", status: 130, ...byExitCode },
      { name: "SIGKILL", status: 137, ...byExitCode },
      { name: "SIGABRT", status: 134, ...byExitCode },
      { name: "SIGSEGV", status: 139, ...byExitCode },
    ]);
  });

  it("leave every other end as it was, with what the command printed on each output", () => {
    const script = 'console.log("2 tests ran"); console.error("1 test failed"); process.exit(7)';
    expect(endOfCommandGivenToRuntime(script)).toEqual({
      status: 7,
      signal: null,
      stdout: "2 tests ran\n",
      stderr: "1 test failed\n",
    });
    expect(endOfCommandGivenToRuntime("process.exit(0)")).toMatchObject({ status: 0, signal: null });
  });
});
