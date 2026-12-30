import { constants } from "node:buffer";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommandGates } from "../command-gates.ts";
import { gateOfNode, makeTemporaryFolder, roundOfGates } from "../testing/rounds-of-gates.ts";

let folder = "";
beforeEach(() => {
  folder = makeTemporaryFolder();
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe("the output of a gate that printed a lot", () => {
  it("has its end and its start told though it is too long to be read as one text", async () => {
    const gates = new CommandGates(join(folder, "evidence"), { slowestPollMs: 50 });
    const { ref } = roundOfGates(folder, []);
    const output = JSON.stringify(join(gates.folderOf(ref), "1-tests", "output.log"));
    const script = [
      'console.log("the beginning")',
      `require("node:fs").truncateSync(${output}, ${constants.MAX_STRING_LENGTH + 1})`,
      'console.log("expected 2, got 3")',
      "process.exitCode = 1",
    ].join("; ");
    const request = roundOfGates(folder, [gateOfNode(script)]);

    expect(await gates.runRound(request)).toMatchObject({
      kind: "failed",
      detail: expect.stringMatching(/expected 2, got 3\nexit code 1$/),
    });
    expect(await gates.evidenceOfFailedGate(request)).toMatchObject({
      firstLines: expect.stringMatching(/^the beginning\n/),
    });
  });

  it("has as many characters of its end told as an event holds, whatever bytes each one takes", async () => {
    const gates = new CommandGates(join(folder, "evidence"), { slowestPollMs: 50 });
    const script = 'process.stdout.write("€".repeat(3000)); process.exitCode = 1';
    const ending = "\nexit code 1";
    expect(await gates.runRound(roundOfGates(folder, [gateOfNode(script)]))).toMatchObject({
      kind: "failed",
      gate: "tests",
      detail: `${"€".repeat(2_000 - ending.length)}${ending}`,
      indexInRound: 0,
    });
  });
});
