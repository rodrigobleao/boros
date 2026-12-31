import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type GateSpec, GateSpecSchema } from "@boros/application";
import { describeGateRunner } from "@boros/application/testing";
import { holdUpLoopOnceLookBegan } from "@boros/jobs/testing";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll } from "vitest";
import { CommandGates } from "../command-gates.ts";

/** The longest part of a command: a long text that a gate prints is handed to it in parts of this size. */
const PART_CHARS = 1_000;

const partsOf = (text: string): string[] =>
  Array.from({ length: Math.ceil(text.length / PART_CHARS) }, (_, n) =>
    text.slice(n * PART_CHARS, (n + 1) * PART_CHARS),
  );

const folders: string[] = [];
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

describeGateRunner("commands of the project, run as jobs in the workspace", () => {
  const folder = mkdtempSync(join(tmpdir(), "boros-gates-contract-"));
  folders.push(folder);
  const counterOf = (name: string) => join(folder, `${name}.count`);
  /** A gate whose command first counts that it ran, then does what the script says. */
  const gate = (name: string, script: string, timeoutMs = 20_000, args: string[] = []): GateSpec =>
    GateSpecSchema.parse({
      name,
      command: [
        "node",
        "-e",
        `require("node:fs").appendFileSync(${JSON.stringify(counterOf(name))}, "x"); ${script}`,
        ...args,
      ],
      timeoutMs,
    });
  const printAndWait = 'printf x >>"$1"; shift; printf %s "$@"; exec sleep 60';
  const go = join(folder, "go");
  const passSoonAfterGo = `setInterval(() => { if (require("node:fs").existsSync(${JSON.stringify(go)})) setTimeout(() => process.exit(0), 1500); }, 20);`;
  const evidence = join(folder, "evidence");
  const seen = (variable: string) => `process.env[${JSON.stringify(variable)}]`;
  return {
    gates: new CommandGates(evidence, { slowestPollMs: 50 }),
    workspace: { stream: StreamIdSchema.parse("stream-1"), path: folder },
    passing: (name) => gate(name, "process.exit(0)"),
    refusing: (name, printed) =>
      gate(
        name,
        'process.stdout.write(process.argv.slice(1).join("")); process.exit(1)',
        20_000,
        partsOf(printed),
      ),
    endedBySignal: (name, printed) =>
      gate(
        name,
        'process.stdout.write(process.argv.slice(1).join("")); process.kill(process.pid, "SIGABRT")',
        20_000,
        partsOf(printed),
      ),
    lasting: (name, timeoutMs, printed) =>
      GateSpecSchema.parse({
        name,
        command: ["sh", "-c", printAndWait, "sh", counterOf(name), ...partsOf(printed)],
        timeoutMs,
      }),
    staying: (name) => gate(name, "setTimeout(() => {}, 60000)", 60_000),
    expecting: (name, variable, value) =>
      gate(name, `process.exit(${seen(variable)} === ${JSON.stringify(value)} ? 0 : 1)`),
    without: (name, variable) => gate(name, `process.exit(${seen(variable)} === undefined ? 0 : 1)`),
    ran: (name) => {
      try {
        return readFileSync(counterOf(name), "utf8").length;
      } catch {
        return 0;
      }
    },
    waiterHeldUp: {
      gatesOfBorosStartedAnew: new CommandGates(evidence, { slowestPollMs: 50 }),
      outlastingTheHoldUp: (name) => gate(name, passSoonAfterGo, 60_000),
      holdUpWhoeverWaits: async () => {
        await holdUpLoopOnceLookBegan();
        writeFileSync(go, "");
      },
    },
  };
});
