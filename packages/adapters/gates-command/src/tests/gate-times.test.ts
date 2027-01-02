import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type GateRequest, GateSpecSchema } from "@boros/application";
import { OUTPUT_FILE, RESULT_FILE } from "@boros/jobs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandGates } from "../command-gates.ts";
import { ASKED_FILE, nameFolderOfGate, writeWhatGateIsAsked } from "../gate-folder.ts";
import { gateOfNode, makeTemporaryFolder, roundOfGates } from "../testing/rounds-of-gates.ts";

let folder = "";
beforeEach(() => {
  folder = makeTemporaryFolder();
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const borosStartedAgain = () => new CommandGates(folder, { slowestPollMs: 50 });

function leaveResultsOfGates(request: GateRequest, results: readonly object[]): void {
  for (const [index, result] of results.entries()) {
    const gate = request.gates[index] ?? gateOfNode("0");
    const folderOfGate = join(borosStartedAgain().folderOf(request.ref), nameFolderOfGate(index + 1, gate));
    mkdirSync(folderOfGate, { recursive: true });
    writeFileSync(join(folderOfGate, ASKED_FILE), writeWhatGateIsAsked(gate, request));
    writeFileSync(join(folderOfGate, RESULT_FILE), JSON.stringify(result));
  }
}

const PASSED = { exitCode: 0, timedOut: false };

describe("how long the gates of a round took", () => {
  it("is read from the folder of each gate, and is absent for a result that an older boros wrote", async () => {
    const request = roundOfGates(folder, [
      gateOfNode("0", 1_000),
      gateOfNode("1", 2_000),
      gateOfNode("2", 3_000),
    ]);
    leaveResultsOfGates(request, [
      { ...PASSED, tookMs: 900 },
      PASSED,
      { exitCode: null, timedOut: true, tookMs: 3_004 },
    ]);

    const { kind, times } = await borosStartedAgain().runRound(request);

    expect(kind).toBe("could_not_run");
    expect(times).toEqual([
      { gate: "tests", indexInRound: 0, tookMs: 900, limitMs: 1_000 },
      { gate: "tests", indexInRound: 1, limitMs: 2_000 },
      { gate: "tests", indexInRound: 2, tookMs: 3_004, limitMs: 3_000 },
    ]);
  });

  it("is told of the gates before one that has no command, and not of that one", async () => {
    const empty = { ...GateSpecSchema.parse({ name: "empty", command: ["node"] }), command: [] };
    const request = roundOfGates(folder, [gateOfNode("0", 1_000), empty]);
    leaveResultsOfGates(request, [{ ...PASSED, tookMs: 900 }]);

    expect(await borosStartedAgain().runRound(request)).toEqual({
      kind: "failed",
      gate: "empty",
      detail: "The gate has no command.",
      indexInRound: 1,
      ranOutOfTime: false,
      times: [{ gate: "tests", indexInRound: 0, tookMs: 900, limitMs: 1_000 }],
    });
  });

  it("is the whole time of a gate that a boros that died had started, the one its own job measured", async () => {
    const started = join(folder, "started");
    const mayEnd = join(folder, "may-end");
    const script = `const fs = require("node:fs"); fs.writeFileSync(${JSON.stringify(started)}, "");
      setInterval(() => { if (fs.existsSync(${JSON.stringify(mayEnd)})) process.exit(0); }, 20);`;
    const request = roundOfGates(folder, [gateOfNode(script)]);
    const askedFirst = borosStartedAgain().runRound(request);
    await vi.waitUntil(() => existsSync(started), { timeout: 20_000 });
    const askedLater = borosStartedAgain().runRound(request);
    writeFileSync(mayEnd, "");

    const { times } = await askedLater;
    const folderOfGate = join(borosStartedAgain().folderOf(request.ref), "1-tests");
    const { tookMs } = JSON.parse(readFileSync(join(folderOfGate, RESULT_FILE), "utf8"));
    expect(tookMs).toEqual(expect.any(Number));
    expect(times).toEqual([{ gate: "tests", indexInRound: 0, tookMs, limitMs: 20_000 }]);
    expect((await askedFirst).times).toEqual(times);
  });
});

describe("whether the gate that ended a round was stopped at its limit, read from what its job left", () => {
  const TIMED_OUT = { exitCode: null, timedOut: true };
  it.each([
    { how: "printed and lasted", result: TIMED_OUT, printed: "at it", kind: "failed", ranOutOfTime: true },
    { how: "lasted in silence", result: TIMED_OUT, printed: "", kind: "could_not_run", ranOutOfTime: true },
    {
      how: "ended well just past it",
      result: { exitCode: 0, timedOut: true },
      printed: "done",
      kind: "failed",
      ranOutOfTime: true,
    },
    {
      how: "judges no work and lasted",
      result: TIMED_OUT,
      printed: "at it",
      judgesNoWork: true,
      kind: "could_not_run",
      ranOutOfTime: true,
    },
    {
      how: "refused the work",
      result: { exitCode: 1, timedOut: false },
      printed: "stopped after 1000 ms",
      kind: "failed",
      ranOutOfTime: false,
    },
    {
      how: "was ended by a signal",
      result: { exitCode: null, timedOut: false },
      printed: "",
      kind: "could_not_run",
      ranOutOfTime: false,
    },
  ])("is $ranOutOfTime of one that $how, each time", async (left) => {
    const gate = { ...gateOfNode("0", 1_000), judgesNoWork: left.judgesNoWork ?? false };
    const request = { ...roundOfGates(folder, []), gates: [gate] };
    leaveResultsOfGates(request, [left.result]);
    const folderOfGate = join(borosStartedAgain().folderOf(request.ref), nameFolderOfGate(1, gate));
    writeFileSync(join(folderOfGate, OUTPUT_FILE), left.printed);

    const first = await borosStartedAgain().runRound(request);
    expect(first).toMatchObject({ kind: left.kind, ranOutOfTime: left.ranOutOfTime });
    expect(await borosStartedAgain().runRound(request)).toEqual(first);
  });
});
