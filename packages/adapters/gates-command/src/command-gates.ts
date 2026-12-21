import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { GateRequest, GateRunner, GateSpec } from "@boros/application";
import type { GateOutcome } from "@boros/kernel";

/** Output of a gate kept in memory. A gate that prints more than this fails, with what fit. */
const MAX_OUTPUT_BYTES = 1_000_000;

/** What a gate may see of the environment of boros. Nothing else is passed on, secrets least of all. */
const PASSED_ON = ["PATH", "HOME", "TMPDIR", "LANG"];

type GateResult = { readonly passed: boolean; readonly detail: string };

function environment(): Record<string, string> {
  const entries = PASSED_ON.flatMap((name) => {
    const value = process.env[name];
    return value === undefined ? [] : [[name, value]];
  });
  return Object.fromEntries(entries);
}

/** Runs the command of a gate as given, with no shell in between. */
function runGate(gate: GateSpec, cwd: string): Promise<GateResult> {
  const [program, ...args] = gate.command;
  if (program === undefined) return Promise.resolve({ passed: false, detail: "The gate has no command." });
  const options = { cwd, env: environment(), timeout: gate.timeoutMs, maxBuffer: MAX_OUTPUT_BYTES };
  return new Promise((resolve) => {
    execFile(program, args, options, (error, stdout, stderr) => {
      const output = `${stdout}${stderr}`;
      if (!error) return resolve({ passed: true, detail: output });
      const reason = error.killed ? `stopped after ${gate.timeoutMs} ms` : error.message;
      resolve({ passed: false, detail: `${output}\n${reason}` });
    });
  });
}

function fileNameOf(gate: GateSpec): string {
  return `${gate.name.replaceAll(/[^A-Za-z0-9_-]/g, "-")}.log`;
}

/**
 * Gates that are commands of the project. They run in order in the workspace, and the first one
 * that fails ends the run. What each one printed is kept as evidence, one file per gate.
 */
export class CommandGates implements GateRunner {
  private readonly evidenceDir: string;

  /** `evidenceDir` is where the output of each gate is kept, one folder per stream. */
  constructor(evidenceDir: string) {
    this.evidenceDir = resolve(evidenceDir);
  }

  async run(request: GateRequest): Promise<GateOutcome> {
    const folder = join(this.evidenceDir, request.workspace.stream);
    await mkdir(folder, { recursive: true });
    for (const gate of request.gates) {
      const result = await runGate(gate, request.workspace.path);
      const verdict = result.passed ? "passed" : "failed";
      await writeFile(
        join(folder, fileNameOf(gate)),
        `$ ${gate.command.join(" ")}\n${result.detail}\n${verdict}\n`,
      );
      if (!result.passed) return { kind: "failed", gate: gate.name };
    }
    return { kind: "passed" };
  }
}
