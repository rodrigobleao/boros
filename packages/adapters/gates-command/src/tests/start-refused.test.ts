import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GateRequest } from "@boros/application";
import { type ExecResult, type ExecWrapper, PathLeadsElsewhere } from "@boros/jobs";
import { MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommandGates } from "../command-gates.ts";
import { gateOfNode, makeTemporaryFolder, roundOfGates } from "../testing/rounds-of-gates.ts";

const REFUSAL = "/caches/store: put the folder back at /caches/store.";

let folder = "";
let whyRefused: Error | undefined;
beforeEach(() => {
  folder = makeTemporaryFolder();
  whyRefused = undefined;
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const refusesWhenTold: ExecWrapper = (spec) => ({
  ...spec,
  makeFolderReady: () => {
    if (whyRefused !== undefined) throw whyRefused;
  },
});

function heldGates(): CommandGates {
  return new CommandGates(join(folder, "evidence"), { slowestPollMs: 50, wrap: () => refusesWhenTold });
}

function countingGate(rest = "") {
  return gateOfNode(`require("node:fs").appendFileSync("ran.txt", "x"); ${rest}`);
}

function timesRan(): number {
  const counter = join(folder, "ran.txt");
  return existsSync(counter) ? readFileSync(counter, "utf8").length : 0;
}

function leaveEndOfGate(gates: CommandGates, request: GateRequest, result: ExecResult): void {
  writeFileSync(join(gates.folderOf(request.ref), "1-tests", "result.json"), JSON.stringify(result));
}

describe("a gate whose start is refused because a folder leads elsewhere", () => {
  it("could not run, with its place in the round, why it was refused and the times of the gates before it, and runs nothing", async () => {
    const gates = heldGates();
    const request = roundOfGates(folder, [gateOfNode("0"), countingGate()]);
    whyRefused = new PathLeadsElsewhere(REFUSAL);
    const refused = { kind: "could_not_run", gate: "tests", detail: REFUSAL, ranOutOfTime: false };
    expect(await gates.runRound(request)).toEqual({ ...refused, indexInRound: 0, times: [] });

    leaveEndOfGate(gates, request, { exitCode: 0, timedOut: false, tookMs: 900 });
    expect(await gates.runRound(request)).toEqual({
      ...refused,
      indexInRound: 1,
      times: [{ gate: "tests", indexInRound: 0, tookMs: 900, limitMs: 20_000 }],
    });
    expect(await gates.evidenceOfFailedGate(request)).toBeUndefined();
    expect(timesRan()).toBe(0);
  });

  it("ends in the same way when it judges no work, as a command of a setup", async () => {
    whyRefused = new PathLeadsElsewhere(REFUSAL);
    const request = roundOfGates(folder, []);
    const gates = [{ ...countingGate(), judgesNoWork: true }];
    expect(await heldGates().runRound({ ...request, gates })).toEqual({
      kind: "could_not_run",
      gate: "tests",
      detail: REFUSAL,
      indexInRound: 0,
      ranOutOfTime: false,
      times: [],
    });
  });

  it("says why in as many characters as an event may hold, from the beginning", async () => {
    whyRefused = new PathLeadsElsewhere(`${REFUSAL}${"x".repeat(MAX_GATE_DETAIL_CHARS)}`);
    const outcome = await heldGates().runRound(roundOfGates(folder, [countingGate()]));
    if (outcome.kind !== "could_not_run") throw new Error("The gate was not told as one that could not run.");
    expect(outcome.detail).toHaveLength(MAX_GATE_DETAIL_CHARS);
    expect(outcome.detail.startsWith(REFUSAL)).toBe(true);
  });

  it("runs when the round is asked again once the folder is back", async () => {
    const request = roundOfGates(folder, [countingGate()]);
    whyRefused = new PathLeadsElsewhere(REFUSAL);
    await heldGates().runRound(request);
    whyRefused = undefined;
    expect(await heldGates().runRound(request)).toMatchObject({ kind: "passed" });
    expect(timesRan()).toBe(1);
  });

  it("is not told of a start that failed for another reason, which fails the round", async () => {
    whyRefused = new Error("The disk is full.");
    await expect(heldGates().runRound(roundOfGates(folder, [countingGate()]))).rejects.toThrow(
      "The disk is full.",
    );
  });
});

describe("a gate that was started before a folder led elsewhere", () => {
  it("still gives its answer when the round is asked again after it ended", async () => {
    const gates = heldGates();
    const request = roundOfGates(folder, [countingGate()]);
    whyRefused = new PathLeadsElsewhere(REFUSAL);
    await gates.runRound(request);
    leaveEndOfGate(gates, request, { exitCode: 0, timedOut: false });

    expect(await heldGates().runRound(request)).toMatchObject({ kind: "passed" });
    expect(timesRan()).toBe(0);
  });

  it("is still waited for while it runs, and does not run twice", async () => {
    const go = join(folder, "go");
    const endsOnceTold = `setInterval(() => { if (require("node:fs").existsSync(${JSON.stringify(go)})) process.exit(0); }, 20)`;
    const request = roundOfGates(folder, [countingGate(endsOnceTold)]);
    const first = heldGates().runRound(request);
    await expect.poll(timesRan, { timeout: 20_000 }).toBe(1);

    whyRefused = new PathLeadsElsewhere(REFUSAL);
    const again = heldGates().runRound(request);
    writeFileSync(go, "");
    expect(await again).toMatchObject({ kind: "passed" });
    expect(await first).toMatchObject({ kind: "passed" });
    expect(timesRan()).toBe(1);
  });

  it("is told, when it failed and its probe is refused, as one that could not run, and nothing is thrown", async () => {
    const gates = heldGates();
    const request = roundOfGates(folder, [countingGate()]);
    whyRefused = new PathLeadsElsewhere(REFUSAL);
    await gates.runRound(request);
    leaveEndOfGate(gates, request, { exitCode: 1, timedOut: false });

    expect(await gates.evidenceOfFailedGate(request)).toEqual({
      kind: "could_not_run",
      gate: "tests",
      ending: { kind: "exited", exitCode: 1 },
      firstLines: "",
    });
  });

  it("has a probe that fails for another reason fail the question", async () => {
    const gates = heldGates();
    const request = roundOfGates(folder, [countingGate()]);
    whyRefused = new PathLeadsElsewhere(REFUSAL);
    await gates.runRound(request);
    leaveEndOfGate(gates, request, { exitCode: 1, timedOut: false });

    whyRefused = new Error("The disk is full.");
    await expect(gates.evidenceOfFailedGate(request)).rejects.toThrow("The disk is full.");
  });
});
