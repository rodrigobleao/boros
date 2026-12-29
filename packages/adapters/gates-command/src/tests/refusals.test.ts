import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommandGates } from "../command-gates.ts";
import { gateOfNode, heldByShell, makeTemporaryFolder, roundOfGates } from "../testing/rounds-of-gates.ts";

let folder = "";
beforeEach(() => {
  folder = makeTemporaryFolder();
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const HELD = { slowestPollMs: 50, wrap: () => heldByShell('exec "$@"') };

const LINES_OF_A_REFUSAL = [
  "sh: /home/key: Operation not permitted",
  "Error: EPERM: listen 0.0.0.0",
  "cat: key: Permission denied",
  "Error: EACCES, open 'key'",
  "touch: key: Read-only file system",
  "Error: EROFS, open 'key'",
  "sandbox-exec: the profile is wrong",
  "bwrap: Can't bind mount /home",
  "Connection blocked by network allowlist",
];

async function evidenceOfPrinted(printed: string, options: ConstructorParameters<typeof CommandGates>[1]) {
  const file = join(folder, "printed.txt");
  writeFileSync(file, printed);
  const script = 'process.stdout.write(require("node:fs").readFileSync("printed.txt")); process.exitCode = 1';
  const gates = new CommandGates(join(folder, "evidence"), options);
  const request = roundOfGates(folder, [gateOfNode(script)]);
  await gates.runRound(request);
  return gates.evidenceOfFailedGate(request);
}

describe("what the sandbox refused", () => {
  it("is told by the lines of the output that name a refusal, wherever they are, and by no other line", async () => {
    const others = ["1 test failed", "the EPERMANENT folder", "bwrap is not here"];
    const printed = [...others, "x".repeat(200_000), ...LINES_OF_A_REFUSAL, "the end"].join("\n");
    expect(await evidenceOfPrinted(printed, HELD)).toMatchObject({
      kind: "failed",
      refusals: LINES_OF_A_REFUSAL,
    });
  });

  it("is absent when no line names a refusal", async () => {
    const evidence = await evidenceOfPrinted("1 test failed\n", HELD);
    expect(evidence).toMatchObject({ kind: "failed", firstLines: "1 test failed" });
    expect(evidence).not.toHaveProperty("refusals");
  });

  it("is absent for a round that nothing held, whatever its gate printed", async () => {
    const evidence = await evidenceOfPrinted(LINES_OF_A_REFUSAL.join("\n"), { slowestPollMs: 50 });
    expect(evidence).toMatchObject({ kind: "failed", firstLines: LINES_OF_A_REFUSAL.join("\n") });
    expect(evidence).not.toHaveProperty("refusals");
  });

  it("is told by ten lines at most, the first ones, each cut to five hundred characters", async () => {
    const lines = Array.from({ length: 12 }, (_, index) => `EPERM ${index} ${"x".repeat(600)}`);
    expect(await evidenceOfPrinted(lines.join("\n"), HELD)).toMatchObject({
      refusals: lines.slice(0, 10).map((line) => line.slice(0, 500)),
    });
  });
});

describe("what a gate left that is there and cannot be read", () => {
  const failing = () => roundOfGates(folder, [gateOfNode('console.log("said"); process.exit(1)')]);
  const fileOfGate = (gates: CommandGates, name: string) =>
    join(gates.folderOf(failing().ref), "1-tests", name);

  it.each([
    ["held", HELD],
    ["not held", { slowestPollMs: 50 }],
  ])("fails the question when it is the output of a round that was %s", async (_, options) => {
    const gates = new CommandGates(join(folder, "evidence"), options);
    await gates.runRound(failing());
    chmodSync(fileOfGate(gates, "output.log"), 0o000);
    await expect(gates.evidenceOfFailedGate(failing())).rejects.toMatchObject({ code: "EACCES" });

    rmSync(fileOfGate(gates, "output.log"));
    mkdirSync(fileOfGate(gates, "output.log"));
    await expect(gates.evidenceOfFailedGate(failing())).rejects.toMatchObject({ code: "EISDIR" });
  });

  it("is told as nothing printed and nothing refused when the output is not there", async () => {
    const gates = new CommandGates(join(folder, "evidence"), HELD);
    await gates.runRound(failing());
    rmSync(fileOfGate(gates, "output.log"));
    expect(await gates.evidenceOfFailedGate(failing())).toEqual({
      kind: "failed",
      gate: "tests",
      ending: { kind: "exited", exitCode: 1 },
      firstLines: "",
    });
  });

  it("is no evidence when the result is not there, as of a gate that was stopped or still runs", async () => {
    const gates = new CommandGates(join(folder, "evidence"), HELD);
    await gates.runRound(failing());
    rmSync(fileOfGate(gates, "result.json"));
    expect(await gates.evidenceOfFailedGate(failing())).toBeUndefined();
  });

  it("fails the question when it is the result, naming its folder and why", async () => {
    const gates = new CommandGates(join(folder, "evidence"), { slowestPollMs: 50 });
    await gates.runRound(failing());
    const result = fileOfGate(gates, "result.json");
    for (const written of ["{ cut", '{"exitCode":"1"}']) {
      writeFileSync(result, written);
      await expect(gates.evidenceOfFailedGate(failing())).rejects.toMatchObject({
        message: `The gate of ${join(gates.folderOf(failing().ref), "1-tests")} left a result that cannot be read.`,
        cause: expect.any(Error),
      });
    }
    chmodSync(result, 0o000);
    await expect(gates.evidenceOfFailedGate(failing())).rejects.toMatchObject({ code: "EACCES" });
  });
});
