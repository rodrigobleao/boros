import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GateOfRound, GateRequest } from "@boros/application";
import { RecordedTroubles } from "@boros/application/testing";
import { isUnderWay, nodeJob, startJob, startOf } from "@boros/jobs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandGates } from "../command-gates.ts";
import { letOwnerRemoveFolder } from "../gate-folder.ts";
import { gateOfNode, makeTemporaryFolder, roundOfGates } from "../testing/rounds-of-gates.ts";
import {
  leaveTemporaryFolderOf,
  makeShortTemporaryFolder,
  refusalOf,
  temporaryFolderExpectedOf,
} from "../testing/temporary-folders.ts";

const JOB_WITH_WRITER = fileURLToPath(new URL("../testing/job-with-writer.ts", import.meta.url));
const PROCESS_THAT_IS_GONE = { pid: 4_000_001, startedAt: "long ago" };

let folder = "";
let temporary = "";
beforeEach(() => {
  folder = makeTemporaryFolder();
  temporary = makeShortTemporaryFolder();
  vi.stubEnv("TMPDIR", temporary);
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const each of [folder, temporary]) {
    letOwnerRemoveFolder(each);
    rmSync(each, { recursive: true, force: true });
  }
});

function borosStartedAgain(): CommandGates {
  return new CommandGates(join(folder, "evidence"), { slowestPollMs: 50 });
}

function unheldGate(script: string, timeoutMs?: number): GateOfRound {
  return { ...gateOfNode(script, timeoutMs), unheld: true };
}

function folderOfGate(request: GateRequest, name = "1-tests"): string {
  return join(borosStartedAgain().folderOf(request.ref), name);
}

const counted = () => join(folder, "counted");
const countingAndLeavingClosedFolder = () => `
  const fs = require("node:fs");
  const closed = process.env.TMPDIR + "/closed";
  fs.mkdirSync(closed);
  fs.writeFileSync(closed + "/draft", "");
  fs.chmodSync(closed, 0o500);
  fs.appendFileSync(${JSON.stringify(counted())}, "x");`;

async function waitUntilGateCounted(): Promise<void> {
  await expect.poll(() => existsSync(counted()), { timeout: 20_000 }).toBe(true);
}

describe("the temporary folder of a gate that ended, with a folder in it that nobody may write in", () => {
  it.each([
    ["passed", "", { kind: "passed" }],
    ["failed", "process.exit(3)", { kind: "failed", detail: "\nexit code 3" }],
  ])("is gone when the gate %s", async (_how, ending, answer) => {
    const request = roundOfGates(folder, [unheldGate(`${countingAndLeavingClosedFolder()} ${ending}`)]);

    expect(await borosStartedAgain().runRound(request)).toMatchObject(answer);
    expect(readFileSync(counted(), "utf8")).toBe("x");
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("is gone when the gate went past its time limit", async () => {
    const lasting = `${countingAndLeavingClosedFolder()} console.log("at it"); setTimeout(() => {}, 60000)`;
    const request = roundOfGates(folder, [unheldGate(lasting, 3_000)]);

    expect(await borosStartedAgain().runRound(request)).toMatchObject({
      detail: "at it\nstopped after 3000 ms",
    });
    expect(existsSync(counted())).toBe(true);
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("is gone when the gate went without a result, before the round says so", async () => {
    const endsItsJob = `${countingAndLeavingClosedFolder()} process.kill(process.ppid, "SIGKILL"); setTimeout(() => {}, 60000)`;
    const request = roundOfGates(folder, [unheldGate(endsItsJob)]);

    await expect(borosStartedAgain().runRound(request)).rejects.toThrow("ended without saying how");
    expect(existsSync(counted())).toBe(true);
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("is gone when the gate was stopped", async () => {
    const lasting = `${countingAndLeavingClosedFolder()} setTimeout(() => {}, 60000)`;
    const request = roundOfGates(folder, [unheldGate(lasting)]);
    const waiting = expect(borosStartedAgain().runRound(request)).rejects.toThrow("ended without saying how");
    await waitUntilGateCounted();
    expect(readdirSync(temporary)).toHaveLength(1);

    await borosStartedAgain().stop(request.ref);
    expect(readdirSync(temporary)).toEqual([]);
    await waiting;
  });

  it("is gone when it was the one of a probe", async () => {
    const gates = borosStartedAgain();
    const request = roundOfGates(folder, [unheldGate("process.exit(1)")]);
    await gates.runRound(request);
    leaveTemporaryFolderOf(folderOfGate(request, "probe-of-1-tests"));

    expect(await gates.evidenceOfFailedGate(request)).toMatchObject({ kind: "failed", gate: "tests" });
    expect(existsSync(join(folderOfGate(request, "probe-of-1-tests"), "result.json"))).toBe(true);
    expect(readdirSync(temporary)).toEqual([]);
  });
});

describe("the temporary folder that a dead boros left", () => {
  const failing = () => unheldGate(`${countingAndLeavingClosedFolder()} process.exit(1)`);
  const other = { ...gateOfNode("process.exit(1)"), name: "other" };

  it("is gone when the round is asked again, of a gate whose answer is there and of its probe, and neither runs again", async () => {
    const request = roundOfGates(folder, [failing()]);
    const first = await borosStartedAgain().runRound(request);
    await borosStartedAgain().evidenceOfFailedGate(request);
    for (const name of ["1-tests", "probe-of-1-tests"]) leaveTemporaryFolderOf(folderOfGate(request, name));
    expect(readdirSync(temporary)).toHaveLength(2);

    expect(await borosStartedAgain().runRound(request)).toEqual(first);
    expect(readdirSync(temporary)).toEqual([]);
    expect(readFileSync(counted(), "utf8")).toBe("x");
  });

  it.each<[string, () => readonly GateOfRound[]]>([
    ["the round no longer has", () => [other]],
    ["is now asked something else, in a round that ends before it", () => [other, unheldGate("0")]],
    ["is now held, in a round that ends before it", () => [other, gateOfNode("0")]],
  ])("is gone when the round is asked again, of a gate that %s", async (_which, gatesNow) => {
    const request = roundOfGates(folder, [{ ...gateOfNode("0"), name: "first" }, failing()]);
    await borosStartedAgain().runRound(request);
    leaveTemporaryFolderOf(folderOfGate(request, "2-tests"));

    const now = { ...request, gates: gatesNow() };
    expect(await borosStartedAgain().runRound(now)).toMatchObject({ kind: "failed", gate: "other" });
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("goes without the evidence of a gate that the round no longer has", async () => {
    const request = roundOfGates(folder, [failing()]);
    await borosStartedAgain().runRound(request);
    const evidence = readdirSync(folderOfGate(request)).sort();
    leaveTemporaryFolderOf(folderOfGate(request));

    await borosStartedAgain().runRound({ ...request, gates: [other] });
    expect(readdirSync(temporary)).toEqual([]);
    expect(readdirSync(folderOfGate(request)).sort()).toEqual(evidence);
  });

  it("is made empty for the gate that starts, also when nothing else is left of the round", async () => {
    const request = roundOfGates(folder, [
      unheldGate('console.log(require("node:fs").readdirSync(process.env.TMPDIR))'),
    ]);
    leaveTemporaryFolderOf(folderOfGate(request));

    expect(await borosStartedAgain().runRound(request)).toMatchObject({ kind: "passed" });
    expect(readFileSync(join(folderOfGate(request), "output.log"), "utf8")).toBe("[]\n");
  });

  it("is gone when the round is stopped or forgotten, of a gate and of its probe", async () => {
    const request = roundOfGates(folder, [failing()]);
    await borosStartedAgain().runRound(request);
    await borosStartedAgain().evidenceOfFailedGate(request);
    for (const end of ["stop", "forgetRound"] as const) {
      for (const name of ["1-tests", "probe-of-1-tests"]) leaveTemporaryFolderOf(folderOfGate(request, name));
      await borosStartedAgain()[end](request.ref);
      expect(readdirSync(temporary)).toEqual([]);
    }
    expect(readdirSync(join(folder, "evidence"))).toEqual([]);
  });

  it("goes after the processes that the gate left, which would write in it again", async () => {
    const request = roundOfGates(folder, [other]);
    const old = folderOfGate(request, "1-old");
    const note = join(folder, "writer");
    const job = nodeJob(JOB_WITH_WRITER, [temporaryFolderExpectedOf(old), note, old]);
    await startJob(old, job);
    await expect.poll(() => existsSync(note), { timeout: 20_000 }).toBe(true);
    const [leader = 0, writer = 0] = readFileSync(note, "utf8").split(" ").map(Number);
    process.kill(leader, "SIGKILL");
    await expect.poll(() => startOf(leader), { timeout: 20_000 }).toBeUndefined();
    expect(await startOf(writer)).toBeDefined();

    expect(await borosStartedAgain().runRound(request)).toMatchObject({ kind: "failed", gate: "other" });
    expect(await startOf(writer)).toBeUndefined();
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("is looked for beside a gate that was held, whose folder gains only the looks that found it gone when there is none", async () => {
    const request = roundOfGates(folder, [other]);
    const old = folderOfGate(request, "1-old");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, "job.json"), JSON.stringify(PROCESS_THAT_IS_GONE));

    expect(await borosStartedAgain().runRound(request)).toMatchObject({ kind: "failed", gate: "other" });
    expect(readdirSync(old)).toEqual(["job.json", "looks.json"]);
  });
});

describe("a round that is stopped with a link in place of the temporary folder of one of its gates", () => {
  it("has all its gates ended and their folders taken away, and the link is told as a trouble and fails nothing", async () => {
    const lasting = unheldGate(`${countingAndLeavingClosedFolder()} setTimeout(() => {}, 60000)`);
    const request = roundOfGates(folder, [{ ...gateOfNode("0"), name: "lint" }, lasting]);
    const waiting = expect(borosStartedAgain().runRound(request)).rejects.toThrow("ended without saying how");
    await waitUntilGateCounted();
    const link = temporaryFolderExpectedOf(folderOfGate(request, "1-lint"));
    symlinkSync(folder, link);
    const troubles = new RecordedTroubles();
    const gates = new CommandGates(join(folder, "evidence"), { slowestPollMs: 50, troubles });

    await gates.stop(request.ref);
    expect(await isUnderWay(folderOfGate(request, "2-tests"))).toBe(false);
    await waiting;
    expect(readdirSync(temporary)).toEqual([basename(link)]);
    const why = `The temporary folder of a gate that ended was not removed: ${refusalOf(link, "a link")}`;
    const about = "the temporary folders of the round round-1 of the stream stream-1";
    expect(troubles.told).toEqual([{ about, wrong: [why] }]);

    unlinkSync(link);
    await gates.stop(request.ref);
    expect(troubles.told.at(-1)).toEqual({ about, wrong: [] });
  });
});
