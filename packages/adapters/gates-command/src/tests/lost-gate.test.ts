import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type GateSpec, RoundCutShort } from "@boros/application";
import {
  MARK_OF_PRINTED_KEY,
  PRINTED_KEY,
  RecordedTroubles,
  TEXT_WITH_KEY,
} from "@boros/application/testing";
import { type ExecWrapper, lostStartsOfFolder } from "@boros/jobs";
import { leaveFolderOfLostJob } from "@boros/jobs/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommandGates, type GateOptions } from "../command-gates.ts";
import { ASKED_FILE, writeWhatGateIsAsked } from "../gate-folder.ts";
import { gateOfNode, makeTemporaryFolder, roundOfGates } from "../testing/rounds-of-gates.ts";

const LONGEST_OUTPUT_END_BYTES = 4 * 1024;
const LAST_ALIVE = "2026-12-24T10:57:02.250Z";
const ABOUT = "the gate tests of the round round-1 of the stream stream-1";
const LOST = "The gate tests of the round round-1 of the stream stream-1 was lost without an answer";

let folder = "";
beforeEach(() => {
  folder = makeTemporaryFolder();
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function gatesThatTell(options: GateOptions = {}) {
  const troubles = new RecordedTroubles();
  const gates = new CommandGates(join(folder, "evidence"), { slowestPollMs: 50, troubles, ...options });
  return { gates, troubles };
}

const lostOnceFile = () => join(folder, "was-lost");

function gateThatKillsItsJobOnce(): GateSpec {
  const written = JSON.stringify(lostOnceFile());
  return gateOfNode(`
    const fs = require("node:fs");
    if (!fs.existsSync(${written})) {
      fs.writeSync(1, ${JSON.stringify(TEXT_WITH_KEY)});
      fs.writeFileSync(${written}, "");
      process.kill(process.ppid, "SIGKILL");
      setTimeout(() => {}, 60000);
    }
  `);
}

const makeCommandUnreadableToItsJob: ExecWrapper = (spec) => ({ ...spec, timeoutMs: Number.NaN });

describe("a gate that was lost", () => {
  it("fails the round with how its process ended, is told as a trouble with what it printed but for its keys, and is no trouble once it answers", async () => {
    const { gates, troubles } = gatesThatTell();
    const asked = roundOfGates(folder, [gateThatKillsItsJobOnce()]);
    const dir = join(gates.folderOf(asked.ref), "1-tests");

    const failure: unknown = await gates.runRound(asked).catch((why: unknown) => why);

    expect(failure).toBeInstanceOf(RoundCutShort);
    const said = String(failure);
    const how = "its process was ended by the signal SIGKILL, last alive at ";
    expect(said).toContain(`The gate tests ended without saying how: ${how}`);
    expect(said.endsWith(`. Its folder is ${dir}.`)).toBe(true);
    expect(troubles.told.map(({ about }) => about)).toEqual([ABOUT]);
    expect(troubles.kindOfEachSubject.get(ABOUT)).toBe("ended");
    const [words = ""] = troubles.told[0]?.wrong ?? [];
    expect(words.startsWith(`${LOST}: ${how}`)).toBe(true);
    const end = `Its folder is ${dir}. The end of what it printed: the first line ${MARK_OF_PRINTED_KEY} the last line`;
    expect(words.endsWith(end)).toBe(true);
    expect(said + words).not.toContain(PRINTED_KEY);

    expect(await gates.runRound(asked)).toMatchObject({ kind: "passed" });
    expect(troubles.told.slice(1)).toEqual([
      { about: ABOUT, wrong: [words] },
      { about: ABOUT, wrong: [] },
    ]);
  });

  it("is told with the code when its job exited with one", async () => {
    const { gates, troubles } = gatesThatTell({ wrap: () => makeCommandUnreadableToItsJob });
    const failed = gates.runRound(roundOfGates(folder, [gateOfNode("0")]));
    await expect(failed).rejects.toThrow(
      "The gate tests ended without saying how: its process ended with the exit code 1, last alive at ",
    );
    expect(troubles.told[0]?.wrong[0]).toContain(
      `${LOST}: its process ended with the exit code 1, last alive`,
    );
  });

  it("is told as a trouble before it is started again when it was lost with no boros there", async () => {
    const { gates, troubles } = gatesThatTell();
    const started = join(folder, "started");
    const script = `require("node:fs").writeFileSync(${JSON.stringify(started)}, "")`;
    const asked = roundOfGates(folder, [gateOfNode(script)]);
    const dir = join(gates.folderOf(asked.ref), "1-tests");
    leaveFolderOfLostJob(dir, {
      start: "5f0c",
      ending: { kind: "not_known" },
      lastAliveAtMs: Date.parse(LAST_ALIVE),
      ranForMs: 3_422_250,
    });
    for (const gate of asked.gates) writeFileSync(join(dir, ASKED_FILE), writeWhatGateIsAsked(gate, asked));
    const wasStartedWhenTold: boolean[] = [];
    troubles.hearEachTelling(() => wasStartedWhenTold.push(existsSync(started)));

    expect(await gates.runRound(asked)).toMatchObject({ kind: "passed" });

    const words = `${LOST}: boros does not know how its process ended, last alive at ${LAST_ALIVE}, had run for 57m 2s. Its folder is ${dir}.`;
    expect(troubles.told).toEqual([
      { about: ABOUT, wrong: [words] },
      { about: ABOUT, wrong: [] },
    ]);
    expect(wasStartedWhenTold).toEqual([false, true]);
  });

  it("keeps the starts that it lost in its folder when its run lost one too and it is started anew", async () => {
    const { gates } = gatesThatTell();
    const asked = roundOfGates(folder, [gateOfNode("0")]);
    const dir = join(gates.folderOf(asked.ref), "1-tests");
    const lost = { start: "5f0c", ending: { kind: "not_known" } } as const;
    leaveFolderOfLostJob(dir, lost);
    for (const gate of asked.gates) writeFileSync(join(dir, ASKED_FILE), writeWhatGateIsAsked(gate, asked));

    const again = { ...asked, gates: asked.gates.map((gate) => ({ ...gate, lostStartsOfItsRun: 1 })) };
    expect(await gates.runRound(again)).toMatchObject({ kind: "passed" });

    expect(await lostStartsOfFolder(dir)).toEqual([expect.objectContaining(lost)]);
  });

  it("is told with no part of a key that was cut where the output that is kept begins", async () => {
    const refuseToStart: ExecWrapper = () => {
      throw new Error("Nothing starts here.");
    };
    const { gates, troubles } = gatesThatTell({ wrap: () => refuseToStart });
    const asked = roundOfGates(folder, [gateOfNode("0")]);
    const dir = join(gates.folderOf(asked.ref), "1-tests");
    const outputEnd = `${PRINTED_KEY.slice(9)} was refused`.padEnd(LONGEST_OUTPUT_END_BYTES, "\n");
    leaveFolderOfLostJob(dir, { start: "5f0c", ending: { kind: "ended_by_boros" }, outputEnd });
    for (const gate of asked.gates) writeFileSync(join(dir, ASKED_FILE), writeWhatGateIsAsked(gate, asked));

    await expect(gates.runRound(asked)).rejects.toThrow("Nothing starts here.");

    const words = `${LOST}: boros ended its process. Its folder is ${dir}. The end of what it printed: was refused`;
    expect(troubles.told).toEqual([{ about: ABOUT, wrong: [words] }]);
  });

  it("is no trouble when it never was: a gate that answers is told of in no way", async () => {
    const { gates, troubles } = gatesThatTell();
    await gates.runRound(roundOfGates(folder, [gateOfNode("process.exit(3)")]));
    expect(troubles.told).toEqual([]);
  });
});

describe("the probe for a gate, when it was lost", () => {
  it("fails the question with how its process ended, and is told as a trouble of the probe and not of the gate", async () => {
    const isProbing = { now: false };
    const breakProbe: ExecWrapper = (spec, dir) =>
      isProbing.now ? makeCommandUnreadableToItsJob(spec, dir) : spec;
    const { gates, troubles } = gatesThatTell({ wrap: () => breakProbe });
    const asked = roundOfGates(folder, [gateOfNode("process.exit(3)")]);
    await gates.runRound(asked);
    isProbing.now = true;

    const failure: unknown = await gates.evidenceOfFailedGate(asked).catch((why: unknown) => why);

    expect(failure).not.toBeInstanceOf(RoundCutShort);
    const how = "its process ended with the exit code 1, last alive at ";
    expect(String(failure)).toContain(`The probe for the gate tests ended without saying how: ${how}`);
    expect(troubles.told).toEqual([
      {
        about: `the probe for the gate tests of the round round-1 of the stream stream-1`,
        wrong: [expect.stringContaining(`was lost without an answer: ${how}`)],
      },
    ]);
  });
});
