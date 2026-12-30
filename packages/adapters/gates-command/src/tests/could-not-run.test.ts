import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type GateRequest, GateSpecSchema } from "@boros/application";
import { EffectIdSchema, MAX_GATE_DETAIL_CHARS, StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { CommandGates } from "../command-gates.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-gates-could-not-run-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const gates = new CommandGates(join(folder, "evidence"), { slowestPollMs: 50 });

const SIZE_TOO_LARGE_TO_READ_WHOLE_BYTES = 3 * 1_024 ** 3;

let rounds = 0;
const roundOf = (...command: string[]): GateRequest => ({
  ref: { stream: StreamIdSchema.parse("stream-1"), id: EffectIdSchema.parse(`round-${++rounds}`) },
  workspace: { stream: StreamIdSchema.parse("stream-1"), path: folder },
  repository: "/repositories/shop.git",
  gates: [GateSpecSchema.parse({ name: "rules", command, timeoutMs: 20_000 })],
  environment: {},
});

const outcomeOfScript = (script: string) => gates.runRound(roundOf("sh", "-c", script));

describe.concurrent("a command that could not run", () => {
  it.each([129, 134, 137, 139, 159])(
    "is one that ends with %i, the exit code of a signal, whatever it printed",
    async (exitCode) => {
      const ending = `ended by a signal, with exit code ${exitCode}`;
      expect(await outcomeOfScript(`exit ${exitCode}`)).toMatchObject({
        kind: "could_not_run",
        gate: "rules",
        detail: `${ending}\nIt printed nothing.`,
        indexInRound: 0,
      });
      expect(
        await outcomeOfScript(`echo 3 files read; echo out of memory >&2; exit ${exitCode}`),
      ).toMatchObject({
        kind: "could_not_run",
        gate: "rules",
        detail: `${ending}\n3 files read\nout of memory`,
        indexInRound: 0,
      });
    },
  );

  it.each([2, 127, 128, 160, 255])(
    "is not one that ends with %i, an ordinary exit code, though it printed nothing",
    async (exitCode) => {
      expect(await outcomeOfScript(`exit ${exitCode}`)).toMatchObject({
        kind: "failed",
        gate: "rules",
        detail: `\nexit code ${exitCode}`,
        indexInRound: 0,
      });
    },
  );

  it.each(["ABRT", "KILL", "SEGV", "TERM"])("is one that is killed by SIG%s", async (signal) => {
    expect(await outcomeOfScript(`kill -${signal} $$`)).toMatchObject({
      kind: "could_not_run",
      gate: "rules",
      detail: "ended by a signal, with no exit code\nIt printed nothing.",
      indexInRound: 0,
    });
  });

  it("is one whose program does not exist, and it says so", async () => {
    expect(await gates.runRound(roundOf("no-such-program-here"))).toMatchObject({
      kind: "could_not_run",
      gate: "rules",
      detail: "could not start: spawn no-such-program-here ENOENT\nIt printed nothing.",
      indexInRound: 0,
    });
  });

  it("is one whose program the system refuses to start for any other reason", async () => {
    const file = join(folder, "plain.txt");
    writeFileSync(file, "no folder");
    expect(await gates.runRound(roundOf(join(file, "program")))).toMatchObject({
      kind: "could_not_run",
      gate: "rules",
      detail: "could not start: Error: spawn ENOTDIR\nIt printed nothing.",
      indexInRound: 0,
    });
  });

  it("is told by the beginning of an output that is too large to be read whole", async () => {
    const asked = roundOf("sh");
    const output = join(gates.folderOf(asked.ref), "1-rules", "output.log");
    const script = [
      `process.stdout.write("no sandbox for you" + "x".repeat(${MAX_GATE_DETAIL_CHARS}))`,
      `require("node:fs").truncateSync(${JSON.stringify(output)}, ${SIZE_TOO_LARGE_TO_READ_WHOLE_BYTES})`,
      "process.exit(134)",
    ].join(";");
    const command = GateSpecSchema.parse({ name: "rules", command: ["node", "-e", script] });

    const outcome = await gates.runRound({ ...asked, gates: [command] });
    if (outcome.kind !== "could_not_run") throw new Error("The gate was not told as one that could not run.");
    expect(outcome.detail).toMatch(/^ended by a signal, with exit code 134\nno sandbox for youx+$/);
    expect(outcome.detail).toHaveLength(MAX_GATE_DETAIL_CHARS);
  });
});
