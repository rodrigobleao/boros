import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { EffectRef } from "@boros/application";
import { RecordedTroubles } from "@boros/application/testing";
import { letOwnerRemoveFolder, nodeJob, temporaryFolderOfJob } from "@boros/jobs";
import { leaveFolderOfEndedJob, makeEndingsUnreadable } from "@boros/jobs/testing";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProcessRuntime } from "../process-runtime.ts";
import { removeTemporaryFoldersOfEndedRuns } from "../temporary-folder-of-run.ts";
import { refusalOfTemporaryFolder, troubleOfTemporaryFolder } from "../testing/place-of-runs.ts";

const OF_NO_RUN = ["boros-0123456789abcdef", "boros-of-someone-else"];
const START = "5f0c";

let root = "";
let runs = "";
let temporary = "";
let troubles = new RecordedTroubles();
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "boros-temporary-folders-left-"));
  runs = join(root, "runs");
  temporary = join(root, "temporary");
  troubles = new RecordedTroubles();
  for (const name of OF_NO_RUN) {
    mkdirSync(join(temporary, name), { recursive: true });
    writeFileSync(join(temporary, name, "kept"), "as it was");
  }
  vi.stubEnv("TMPDIR", temporary);
});
afterEach(() => {
  vi.unstubAllEnvs();
  letOwnerRemoveFolder(root);
  rmSync(root, { recursive: true, force: true });
});

const runOf = (stream: string, id: string): EffectRef => ({
  stream: StreamIdSchema.parse(stream),
  id: EffectIdSchema.parse(id),
});

const folderOf = ({ stream, id }: EffectRef) => join(runs, stream, id);

const startBoros = () =>
  new ProcessRuntime(
    runs,
    (dir) => nodeJob("never-started.ts", [dir]),
    undefined,
    troubles,
  ).endProcessesLeftByEndedRuns();

function leaveEndedRun(run: EffectRef, processesEnded = 0): string {
  leaveFolderOfEndedJob(folderOf(run), START, processesEnded);
  const own = temporaryFolderOfJob(folderOf(run));
  mkdirSync(own);
  writeFileSync(join(own, "draft"), "of a run that ended");
  return own;
}

function expectOnlyThoseOfNoRun(...besides: string[]): void {
  const names = readdirSync(temporary).map((name) => join(temporary, name));
  const expected = [...OF_NO_RUN.map((name) => join(temporary, name)), ...besides];
  expect(names.toSorted()).toEqual(expected.toSorted());
  for (const name of OF_NO_RUN) expect(readdirSync(join(temporary, name))).toEqual(["kept"]);
}

const first = runOf("stream-1", "run-1");
const second = runOf("stream-1", "run-2");
const third = runOf("stream-2", "run-1");

describe("the temporary folders of runs that ended with nobody there, when boros starts", () => {
  it("are taken away, each, with what is of no run left as it was, and a second start gives the same", async () => {
    for (const run of [first, second, third]) leaveEndedRun(run, 1);

    const told = await startBoros();
    expect(told).toHaveLength(3);
    expectOnlyThoseOfNoRun();

    expect(await startBoros()).toEqual(told);
    expectOnlyThoseOfNoRun();
    expect(troubles.told).toEqual([]);
  });

  it("are taken away but for one with a link in its place, which is told with its run", async () => {
    const link = leaveEndedRun(first);
    const target = join(root, "of-another-program");
    mkdirSync(target);
    rmSync(link, { recursive: true });
    symlinkSync(target, link);
    for (const run of [second, third]) leaveEndedRun(run);

    expect(await startBoros()).toEqual([]);

    expectOnlyThoseOfNoRun(link);
    expect(readlinkSync(link)).toBe(target);
    expect(troubles.told).toEqual([
      troubleOfTemporaryFolder(first, refusalOfTemporaryFolder(link, "a link")),
    ]);
  });

  it("stay when what their run left could not be ended, which is told as before, and the others go", async () => {
    const stays = leaveEndedRun(first);
    rmSync(folderOf(first), { recursive: true });
    makeEndingsUnreadable(folderOf(first));
    for (const run of [second, third]) leaveEndedRun(run);

    const why = `What ended runs left in ${folderOf(first)} may still be running: Error: EISDIR`;
    expect(await startBoros()).toEqual([{ kind: "failed", why: expect.stringContaining(why) }]);

    expectOnlyThoseOfNoRun(stays);
    expect(troubles.told).toEqual([]);
  });

  it.each([
    { what: "the folder of their stream", closed: () => join(runs, first.stream), stay: [first, second] },
    { what: "the folder of all runs", closed: () => runs, stay: [first, second, third] },
  ])("stay when $what cannot be read, which is told, and the others go", async ({ closed, stay }) => {
    for (const run of [first, second, third]) leaveEndedRun(run);
    const staying = stay.map((run) => temporaryFolderOfJob(folderOf(run)));
    chmodSync(closed(), 0o000);

    const why = `What ended runs left in ${closed()} may still be running: Error: EACCES`;
    expect(await startBoros()).toEqual([{ kind: "failed", why: expect.stringContaining(why) }]);

    expectOnlyThoseOfNoRun(...staying);
  });
});

describe("the temporary folders of the runs that are named", () => {
  it("are taken away when the data folder is given by a relative path", async () => {
    const own = leaveEndedRun(first);
    const other = leaveEndedRun(second);
    const fromHere = (path: string) => relative(process.cwd(), path);

    await removeTemporaryFoldersOfEndedRuns(fromHere(runs), [fromHere(folderOf(first))], troubles);

    expect(existsSync(own)).toBe(false);
    expectOnlyThoseOfNoRun(other);
  });
});
