import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Work } from "@boros/application";
import { leaveFolderOfEndedJob } from "@boros/jobs/testing";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adaptersOverFolder } from "../../testing/adapters-over-folder.ts";
import { underWayOf } from "../compose.ts";

let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "boros-processes-left-wiring-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const ref = { stream: StreamIdSchema.parse("books"), id: EffectIdSchema.parse("effect-1") };
const run: Work = { kind: "run", ref };
const round: Work = { kind: "gates", ref };

describe("the processes that were ended after work, as the cli wires the runs and the gates", () => {
  it("are told of all the work, and of a run and a round of gates apart though both have the same names", async () => {
    const { runtime, gates } = adaptersOverFolder(folder);
    leaveFolderOfEndedJob(runtime.folderOfRun(ref), "5f0c", 2);
    leaveFolderOfEndedJob(join(gates.folderOf(ref), "1-tests"), "77dd", 3);
    const ofRun = { kind: "ended", work: run, start: "books/effect-1:5f0c", count: 2 };
    const ofRound = { kind: "ended", work: round, start: "books/effect-1/1-tests:77dd", count: 3 };

    const underWay = underWayOf(runtime, gates);

    expect(await underWay.endProcessesLeftByEndedWork()).toEqual([ofRun, ofRound]);
    expect(await underWay.processesEndedAfterWork(run)).toEqual([ofRun]);
    expect(await underWay.processesEndedAfterWork(round)).toEqual([ofRound]);
  });
});
