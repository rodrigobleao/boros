import {
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { GateOfRound } from "@boros/application";
import { RecordedTroubles } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandGates } from "../command-gates.ts";
import { gateOfNode, makeTemporaryFolder, roundOfGates } from "../testing/rounds-of-gates.ts";
import { makeShortTemporaryFolder, temporaryFolderExpectedOf } from "../testing/temporary-folders.ts";

const meanwhile = vi.hoisted(
  (): Record<"beforeMaking" | "beforeOpening", (path: unknown) => void> => ({
    beforeMaking: () => {},
    beforeOpening: () => {},
  }),
);
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    mkdirSync: (...asked: Parameters<typeof fs.mkdirSync>) => {
      meanwhile.beforeMaking(asked[0]);
      return fs.mkdirSync(...asked);
    },
    chmodSync: (...asked: Parameters<typeof fs.chmodSync>) => {
      meanwhile.beforeOpening(asked[0]);
      fs.chmodSync(...asked);
    },
  };
});

const ABOUT_ROUND = "the temporary folders of the round round-1 of the stream stream-1";

let folder = "";
let temporary = "";
beforeEach(() => {
  folder = makeTemporaryFolder();
  temporary = makeShortTemporaryFolder();
  vi.stubEnv("TMPDIR", temporary);
});
afterEach(() => {
  meanwhile.beforeMaking = () => {};
  meanwhile.beforeOpening = () => {};
  vi.unstubAllEnvs();
  for (const each of [folder, temporary]) rmSync(each, { recursive: true, force: true });
});

function prepareRoundOfUnheldGate() {
  const troubles = new RecordedTroubles();
  const gates = new CommandGates(join(folder, "evidence"), { slowestPollMs: 50, troubles });
  const gate: GateOfRound = { ...gateOfNode("0"), unheld: true };
  const request = roundOfGates(folder, [gate]);
  const folderOfGate = join(gates.folderOf(request.ref), "1-tests");
  return { gates, troubles, request, folderOfGate, own: temporaryFolderExpectedOf(folderOfGate) };
}

describe("the temporary folder of a gate, when another acts on its name at the same moment", () => {
  it("fails the round when a link appears between the look and the making, and does not follow it", async () => {
    const { gates, request, own } = prepareRoundOfUnheldGate();
    const target = join(folder, "of-someone-else");
    mkdirSync(target);
    writeFileSync(join(target, "kept"), "as it was");
    meanwhile.beforeMaking = (path) => {
      if (path === own) symlinkSync(target, own);
    };

    await expect(gates.runRound(request)).rejects.toMatchObject({ code: "EEXIST", path: own });
    expect(readlinkSync(own)).toBe(target);
    expect(readFileSync(join(target, "kept"), "utf8")).toBe("as it was");
  });

  it("is no failure when another boros removes the folder at the same moment", async () => {
    const { gates, troubles, request, folderOfGate, own } = prepareRoundOfUnheldGate();
    for (const each of [folderOfGate, own]) mkdirSync(each, { recursive: true });
    const opened: unknown[] = [];
    meanwhile.beforeOpening = (path) => {
      opened.push(path);
      rmSync(own, { recursive: true });
    };

    await gates.stop(request.ref);
    expect(opened).toEqual([own]);
    expect(troubles.told).toEqual([{ about: ABOUT_ROUND, wrong: [] }]);
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("is not taken for gone when it cannot be opened for its owner: that is told of a round that is stopped, and fails one that is forgotten", async () => {
    const { gates, troubles, request, folderOfGate, own } = prepareRoundOfUnheldGate();
    for (const each of [folderOfGate, own]) mkdirSync(each, { recursive: true });
    meanwhile.beforeOpening = () => {
      throw new Error("The mode cannot be changed.");
    };

    await gates.stop(request.ref);
    const why = "The temporary folder of a gate that ended was not removed: The mode cannot be changed.";
    expect(troubles.told).toEqual([{ about: ABOUT_ROUND, wrong: [why] }]);
    expect(troubles.kindOfEachSubject.get(ABOUT_ROUND)).toBe("ended");
    await expect(gates.forgetRound(request.ref)).rejects.toThrow("The mode cannot be changed.");
    expect(readdirSync(temporary)).toHaveLength(1);
  });
});
