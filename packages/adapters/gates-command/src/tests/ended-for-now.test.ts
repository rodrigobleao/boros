import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type GateSpec, GateSpecSchema, RoundCutShort } from "@boros/application";
import { pidWrittenIn, startStubbornNodeScript, waitUntilGone } from "@boros/jobs/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommandGates } from "../command-gates.ts";
import { makeTemporaryFolder, roundOfGates } from "../testing/rounds-of-gates.ts";

let folder = "";
beforeEach(() => {
  folder = makeTemporaryFolder();
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const startedAgain = () => new CommandGates(join(folder, "evidence"), { slowestPollMs: 50 });

const fileOf = (name: string) => join(folder, name);
const timesRun = (name: string) => (existsSync(fileOf(name)) ? readFileSync(fileOf(name), "utf8").length : 0);

function gateThatCounts(name: string, thenDo = ""): GateSpec {
  const script = `require("node:fs").appendFileSync(${JSON.stringify(fileOf(name))}, "x"); ${thenDo}`;
  return GateSpecSchema.parse({ name, command: ["node", "-e", script], timeoutMs: 60_000 });
}

function gateThatLastsTheFirstTime(name: string, pidFile: string): GateSpec {
  const written = JSON.stringify(pidFile);
  const last = `${startStubbornNodeScript(pidFile)} setTimeout(() => {}, 60000);`;
  return gateThatCounts(name, `if (!require("node:fs").existsSync(${written})) { ${last} }`);
}

describe("a round of gates that is ended for now", () => {
  it("ends the gate that runs with the process it started, starts no other, and goes on from that gate when asked again", async () => {
    const pidFile = fileOf("left.pid");
    const gates = [
      gateThatCounts("lint"),
      gateThatLastsTheFirstTime("tests", pidFile),
      gateThatCounts("types"),
    ];
    const asked = roundOfGates(folder, gates);
    const cutShort = expect(startedAgain().runRound(asked)).rejects.toBeInstanceOf(RoundCutShort);
    const left = await pidWrittenIn(pidFile);

    await startedAgain().endForNow(asked.ref);

    await cutShort;
    await waitUntilGone(left);
    expect(await startedAgain().underWay()).toEqual([]);
    expect(["lint", "tests", "types"].map(timesRun)).toEqual([1, 1, 0]);
    expect(await startedAgain().wasEndedForNow(asked.ref)).toBe(true);

    expect(await startedAgain().runRound(asked)).toMatchObject({ kind: "passed" });
    expect(["lint", "tests", "types"].map(timesRun)).toEqual([1, 2, 1]);
    expect(await startedAgain().wasEndedForNow(asked.ref)).toBe(false);
  });

  it("starts no other gate once whoever waits says, between two of them, that the wait is given up", async () => {
    const asked = roundOfGates(folder, [gateThatCounts("lint"), gateThatCounts("tests")]);
    const isGivenUp = async () => timesRun("lint") === 1;
    await expect(startedAgain().runRound(asked, isGivenUp)).rejects.toThrow(
      "Nobody waits for the round any more, so the gate tests is not started.",
    );
    expect(["lint", "tests"].map(timesRun)).toEqual([1, 0]);

    expect(await startedAgain().runRound(asked)).toMatchObject({ kind: "passed" });
    expect(["lint", "tests"].map(timesRun)).toEqual([1, 1]);
  });

  it("keeps the refusal of a gate that had already ended", async () => {
    const asked = roundOfGates(folder, [gateThatCounts("lint", "process.exit(3)")]);
    const refused = await startedAgain().runRound(asked);
    expect(refused).toMatchObject({ kind: "failed", gate: "lint", indexInRound: 0 });

    await startedAgain().endForNow(asked.ref);
    expect(await startedAgain().runRound(asked)).toEqual(refused);
    expect(timesRun("lint")).toBe(1);
  });

  it("leaves no folder for a round that never was", async () => {
    const { ref } = roundOfGates(folder, []);
    await startedAgain().endForNow(ref);
    expect(existsSync(startedAgain().folderOf(ref))).toBe(false);
  });
});
