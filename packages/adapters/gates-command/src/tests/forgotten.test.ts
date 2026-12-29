import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ExecSpec, startOf } from "@boros/jobs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommandGates, type GateOptions } from "../command-gates.ts";
import { gateOfNode, makeTemporaryFolder, roundOfGates } from "../testing/rounds-of-gates.ts";

let folder = "";
let evidence = "";
beforeEach(() => {
  folder = makeTemporaryFolder();
  evidence = join(folder, "evidence");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const failing = [gateOfNode("process.exit(1)")];

function gatesWith(options: GateOptions = {}): CommandGates {
  return new CommandGates(evidence, { slowestPollMs: 50, ...options });
}

describe("a round of gates that is forgotten", () => {
  it("leaves nothing of itself, its probe and the mark that stopped it included, nor the empty folder of its stream", async () => {
    const gates = gatesWith();
    const request = roundOfGates(folder, failing);
    await gates.runRound(request);
    await gates.evidenceOfFailedGate(request);
    await gates.stop(request.ref);
    expect(readdirSync(gates.folderOf(request.ref)).sort()).toEqual([
      "1-tests",
      "probe-of-1-tests",
      "stopped",
    ]);

    for (const _time of ["first", "second"]) {
      await gates.forgetRound(request.ref);
      expect(readdirSync(evidence)).toEqual([]);
    }
    expect(await gates.runRound(request)).toMatchObject({ kind: "failed", gate: "tests" });
  });

  it("leaves the folder of its stream while another round is in it, with no mark on that round", async () => {
    const gates = gatesWith();
    const request = roundOfGates(folder, failing);
    const other = roundOfGates(folder, failing, "round-2");
    await gates.runRound(request);
    await gates.runRound(other);
    await gates.forgetRound(request.ref);

    expect(readdirSync(join(evidence, "stream-1"))).toEqual(["round-2"]);
    expect(readdirSync(gates.folderOf(other.ref))).toEqual(["1-tests"]);
  });

  it("has the gate that is under way ended first", async () => {
    const started = join(folder, "started");
    const script = `require("node:fs").writeFileSync(${JSON.stringify(started)}, String(process.pid)); setTimeout(() => {}, 60000)`;
    const gates = gatesWith();
    const request = roundOfGates(folder, [gateOfNode(script, 60_000)]);
    const ended = expect(gates.runRound(request)).rejects.toThrow("ended without saying how");
    const pidIn = () => (existsSync(started) ? Number(readFileSync(started, "utf8")) : 0);
    await expect.poll(pidIn, { timeout: 20_000 }).toBeGreaterThan(0);

    await gates.forgetRound(request.ref);

    await ended;
    await expect.poll(() => startOf(pidIn()), { timeout: 20_000 }).toBeUndefined();
    expect(readdirSync(evidence)).toEqual([]);
    expect(await gates.underWay()).toEqual([]);
  });

  it("goes also when a gate left a folder that nobody may write in", async () => {
    const wrap = () => (spec: ExecSpec, dir: string) => {
      const store = join(dir, "tmp", "store");
      mkdirSync(store, { recursive: true });
      writeFileSync(join(store, "package.txt"), "kept");
      chmodSync(store, 0o500);
      return spec;
    };
    const gates = gatesWith({ wrap });
    const request = roundOfGates(folder, failing);
    await gates.runRound(request);

    await gates.forgetRound(request.ref);
    expect(readdirSync(evidence)).toEqual([]);
  });
});
