import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type GateSpec, GateSpecSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { CommandGates } from "./command-gates.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-gates-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const evidence = join(folder, "evidence");
const workspace = { stream: StreamIdSchema.parse("stream-1"), path: folder };
const gates = new CommandGates(evidence);

const gate = (name: string, script: string, timeoutMs = 5_000): GateSpec =>
  GateSpecSchema.parse({ name, command: ["node", "-e", script], timeoutMs });

/** A script that does nothing and exits with zero. */
const NOTHING = "0";

describe("gates that are commands", () => {
  it("pass when every command exits with zero", async () => {
    const outcome = await gates.run({ workspace, gates: [gate("lint", NOTHING), gate("tests", NOTHING)] });
    expect(outcome).toEqual({ kind: "passed" });
  });

  it("fail at the first command that does not, name it, and skip the rest", async () => {
    const marker = join(folder, "ran-after.txt");
    const outcome = await gates.run({
      workspace,
      gates: [
        gate("lint", NOTHING),
        gate("tests", "process.exit(3)"),
        gate("later", `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "")`),
      ],
    });
    expect(outcome).toEqual({ kind: "failed", gate: "tests" });
    expect(() => readFileSync(marker)).toThrow();
  });

  it("run in the workspace", async () => {
    writeFileSync(join(folder, "present.txt"), "here");
    const script = 'require("node:fs").readFileSync("present.txt")';
    expect(await gates.run({ workspace, gates: [gate("reads", script)] })).toEqual({ kind: "passed" });
  });

  it("fail a command that runs past its time limit", async () => {
    const outcome = await gates.run({
      workspace,
      gates: [gate("slow", "setTimeout(() => {}, 60000)", 1_000)],
    });
    expect(outcome).toEqual({ kind: "failed", gate: "slow" });
  });

  it("keep what each command printed as evidence", async () => {
    await gates.run({
      workspace,
      gates: [gate("unit tests", 'console.log("2 tests failed"); process.exit(1)')],
    });
    const log = readFileSync(join(evidence, "stream-1", "unit-tests.log"), "utf8");
    expect(log).toContain("2 tests failed");
    expect(log.trimEnd().endsWith("failed")).toBe(true);
  });

  it("do not pass the environment of boros on to the command", async () => {
    process.env["BOROS_TEST_SECRET"] = "do-not-leak";
    const script = "process.exit(process.env.BOROS_TEST_SECRET ? 1 : 0)";
    expect(await gates.run({ workspace, gates: [gate("env", script)] })).toEqual({ kind: "passed" });
    delete process.env["BOROS_TEST_SECRET"];
  });
});
