import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type GateRequest, type GateSpec, GateSpecSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { CommandGates } from "../command-gates.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-gates-unreadable-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** The files a test made unreadable, given back their mode so that the folder can be removed. */
const locked: string[] = [];
afterEach(() => {
  for (const file of locked.splice(0)) {
    try {
      chmodSync(file, 0o644);
    } catch {
      // The gate did not get as far as making this file.
    }
  }
});

const evidence = join(folder, "evidence");
const workspace = { stream: StreamIdSchema.parse("stream-1"), path: folder };
const gates = new CommandGates(evidence, { slowestPollMs: 50 });

let rounds = 0;
const round = (specs: GateSpec[], id = `round-${++rounds}`): GateRequest => ({
  ref: { stream: workspace.stream, id: EffectIdSchema.parse(id) },
  workspace,
  repository: "/repositories/shop.git",
  gates: specs,
  environment: {},
});

const gate = (name: string, script: string): GateSpec =>
  GateSpecSchema.parse({ name, command: ["node", "-e", script], timeoutMs: 20_000 });

const countingIn = (file: string) => `require("node:fs").appendFileSync(${JSON.stringify(file)}, "x")`;

/** Where a gate of a round keeps a file. The gate is the first of its round. */
const fileOf = (request: GateRequest, name: string, file: string) =>
  join(gates.folderOf(request.ref), `1-${name}`, file);

describe("what was asked of a gate, asked for again", () => {
  it("fails the round when it cannot be read, and does not run the gate again", async () => {
    const counter = join(folder, "unreadable-asked.txt");
    const asked = round([gate("tests", countingIn(counter))]);
    await gates.runRound(asked);
    const file = fileOf(asked, "tests", "asked.json");
    locked.push(file);
    // Write-only: it can no longer be read, and could still be emptied.
    chmodSync(file, 0o200);

    await expect(gates.runRound(asked)).rejects.toMatchObject({ code: "EACCES" });
    expect(readFileSync(counter, "utf8")).toBe("x");
  });

  it("runs the gate again when it is not there, as a folder that does not say what was asked", async () => {
    const counter = join(folder, "missing-asked.txt");
    const asked = round([gate("tests", countingIn(counter))]);
    await gates.runRound(asked);
    rmSync(fileOf(asked, "tests", "asked.json"));

    expect(await gates.runRound(asked)).toMatchObject({ kind: "passed" });
    expect(readFileSync(counter, "utf8")).toBe("xx");
  });
});

describe("the output of a failed gate", () => {
  it("fails the round when it cannot be read, instead of a failure with nothing to show", async () => {
    const asked = round([]);
    const output = fileOf(asked, "tests", "output.log");
    locked.push(output);
    const script = `require("node:fs").chmodSync(${JSON.stringify(output)}, 0o000); process.exit(1)`;

    await expect(gates.runRound({ ...asked, gates: [gate("tests", script)] })).rejects.toMatchObject({
      code: "EACCES",
    });
  });

  it("is told as nothing printed when it is not there", async () => {
    const asked = round([]);
    const output = fileOf(asked, "tests", "output.log");
    const script = `require("node:fs").rmSync(${JSON.stringify(output)}); process.exit(1)`;

    expect(await gates.runRound({ ...asked, gates: [gate("tests", script)] })).toMatchObject({
      kind: "failed",
      gate: "tests",
      detail: "\nexit code 1",
      indexInRound: 0,
    });
  });

  it("is told as nothing printed when it is not there and the gate could not run", async () => {
    const asked = round([]);
    const output = fileOf(asked, "tests", "output.log");
    const script = `require("node:fs").rmSync(${JSON.stringify(output)}); process.exit(134)`;

    expect(await gates.runRound({ ...asked, gates: [gate("tests", script)] })).toMatchObject({
      kind: "could_not_run",
      gate: "tests",
      detail: "ended by a signal, with exit code 134\nIt printed nothing.",
      indexInRound: 0,
    });
  });
});

describe("a gate whose command ran no test", () => {
  it("passes, and names it as any other pass", async () => {
    // An empty folder, so that the runner finds none of the test files of this suite.
    const empty = join(folder, "no-tests");
    mkdirSync(empty);
    const runner = GateSpecSchema.parse({ name: "tests", command: ["node", "--test"], timeoutMs: 20_000 });
    const asked = { ...round([runner]), workspace: { ...workspace, path: empty } };

    expect(await gates.runRound(asked)).toMatchObject({ kind: "passed" });
    expect(readFileSync(fileOf(asked, "tests", "output.log"), "utf8")).toMatch(/tests 0/);
  });
});
