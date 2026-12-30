import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EffectRef } from "@boros/application";
import { leaveFolderOfEndedJob, makeEndingsUnreadable } from "@boros/jobs/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommandGates } from "../command-gates.ts";
import { gateOfNode, makeTemporaryFolder, roundOfGates } from "../testing/rounds-of-gates.ts";

let folder = "";
let evidence = "";
beforeEach(() => {
  folder = makeTemporaryFolder();
  evidence = join(folder, "evidence");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const startedAgain = () => new CommandGates(evidence, { slowestPollMs: 50 });

const endedAfter = (ref: EffectRef, start: string, count: number) => ({
  kind: "ended",
  work: { kind: "gates", ref },
  start,
  count,
});

const refusal = (gate: string) => ({
  kind: "failed",
  why: expect.stringContaining(`What ended gates left in ${gate} may still be running: Error: EISDIR`),
});

describe("the processes that were ended after gates", () => {
  const first = () => roundOfGates(folder, []).ref;
  const second = () => roundOfGates(folder, [], "round-2").ref;

  it("are told with their round for each of its gates and its probe, of all rounds and of the one that is asked for", async () => {
    leaveFolderOfEndedJob(join(evidence, "stream-1/round-1/1-lint"), "5f0c", 2);
    leaveFolderOfEndedJob(join(evidence, "stream-1/round-1/2-tests"), "", 1);
    leaveFolderOfEndedJob(join(evidence, "stream-1/round-1/3-types"), "33cc", 0);
    leaveFolderOfEndedJob(join(evidence, "stream-1/round-1/probe-of-2-tests"), "", 1);
    leaveFolderOfEndedJob(join(evidence, "stream-1/round-2/1-lint"), "77dd", 1);
    const ofFirst = [
      endedAfter(first(), "stream-1/round-1/1-lint:5f0c", 2),
      endedAfter(first(), "stream-1/round-1/2-tests:", 1),
      endedAfter(first(), "stream-1/round-1/probe-of-2-tests:", 1),
    ];
    const ofSecond = [endedAfter(second(), "stream-1/round-2/1-lint:77dd", 1)];

    const told = await startedAgain().endProcessesLeftByEndedRounds();
    expect(told).toHaveLength(4);
    expect(told).toEqual(expect.arrayContaining([...ofFirst, ...ofSecond]));
    const toldOfFirst = await startedAgain().processesEndedAfterRound(first());
    expect(toldOfFirst).toHaveLength(3);
    expect(toldOfFirst).toEqual(expect.arrayContaining(ofFirst));
    expect(await startedAgain().processesEndedAfterRound(second())).toEqual(ofSecond);
    expect(await startedAgain().processesEndedAfterRound(roundOfGates(folder, [], "never").ref)).toEqual([]);
  });

  it("are told for nobody when the names of the folder are not a stream and a round", async () => {
    leaveFolderOfEndedJob(join(evidence, "not a stream/round-1/1-lint"), "5f0c", 1);
    leaveFolderOfEndedJob(join(evidence, "stream-1/not a round/1-lint"), "77dd", 1);
    expect(await startedAgain().endProcessesLeftByEndedRounds()).toEqual([]);
  });

  it("are told beside the gate whose folder cannot be read, which is named with why", async () => {
    leaveFolderOfEndedJob(join(evidence, "stream-1/round-1/1-lint"), "5f0c", 1);
    makeEndingsUnreadable(join(evidence, "stream-1/round-1/2-tests"));
    const told = [
      endedAfter(first(), "stream-1/round-1/1-lint:5f0c", 1),
      refusal(join(evidence, "stream-1/round-1/2-tests")),
    ];
    expect(await startedAgain().endProcessesLeftByEndedRounds()).toEqual(told);
    expect(await startedAgain().processesEndedAfterRound(first())).toEqual(told);
  });

  it("are still told after the folder of the gate was emptied for another question, with nothing else of it left", async () => {
    const asked = roundOfGates(folder, [gateOfNode("0")]);
    const gate = join(startedAgain().folderOf(asked.ref), "1-tests");
    leaveFolderOfEndedJob(gate, "5f0c", 2);
    writeFileSync(join(gate, "of-the-old-question"), "");
    const told = [endedAfter(asked.ref, "stream-1/round-1/1-tests:5f0c", 2)];

    expect(await startedAgain().runRound(asked)).toMatchObject({ kind: "passed" });
    expect(existsSync(join(gate, "of-the-old-question"))).toBe(false);
    expect(await startedAgain().processesEndedAfterRound(asked.ref)).toEqual(told);
    expect(await startedAgain().endProcessesLeftByEndedRounds()).toEqual(told);
  });
});
