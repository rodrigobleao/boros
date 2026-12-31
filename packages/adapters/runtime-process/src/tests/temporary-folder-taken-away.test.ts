import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import type { RunRequest } from "@boros/application";
import { RecordedTroubles } from "@boros/application/testing";
import { inspectJob, isUnderWay, markStopped, nodeJob, reapJob, startJob, startOf } from "@boros/jobs";
import { describe, expect, it, vi } from "vitest";
import { REQUEST_FILE } from "../constants.ts";
import type { ProcessRuntime } from "../process-runtime.ts";
import { writeRequestAllAtOnce } from "../run-folder.ts";
import { noteOfRun, readTemporaryFolderFoundBy, TARGET_OF_LINK } from "../testing/notes-of-run.ts";
import {
  DEAF_JOB,
  placeOfRuns,
  RUNNER,
  RUNNER_OF_OLDER_BOROS,
  refusalOfTemporaryFolder,
  troubleOfTemporaryFolder,
} from "../testing/place-of-runs.ts";

const SHORT_LIMIT_MS = 600;

const place = placeOfRuns();

const kindOfEnding = async (runtime: ProcessRuntime, request: RunRequest) =>
  (await runtime.start(request)).ending.kind;

describe("the temporary folder of a run that ended, with a folder in it that nobody may write in", () => {
  it.each([
    ["answered", "look close", undefined, "answered"],
    ["failed", "look close crash", undefined, "failed"],
    ["went past its time limit", "look close obey", SHORT_LIMIT_MS, "failed"],
    ["went past its time limit and did not listen", "look close hang", SHORT_LIMIT_MS, "failed"],
  ])("is gone when the run %s, before that is answered", async (_how, instructions, timeoutMs, kind) => {
    const request = place.askFor(instructions, timeoutMs === undefined ? {} : { timeoutMs });
    expect(await kindOfEnding(place.borosStartedAgain(), request)).toBe(kind);
    expect(place.leftInTemporaryFolder()).toEqual([]);
    expect(existsSync(noteOfRun(request, "found"))).toBe(true);
  });

  it("is gone when the run was lost, before that is told", async () => {
    const request = place.askFor("look close die");
    await expect(place.borosStartedAgain().start(request)).rejects.toThrow("ended without a report");
    expect(place.leftInTemporaryFolder()).toEqual([]);
    expect(existsSync(noteOfRun(request, "found"))).toBe(true);
  });

  it("is gone when the report of the run cannot be read, before that is told", async () => {
    const runner = (dir: string) => nodeJob(RUNNER_OF_OLDER_BOROS, [dir]);
    const older = place.borosStartedAgain({ runner });
    await expect(older.start(place.askFor("look"))).rejects.toThrow("cannot be read");
    expect(place.leftInTemporaryFolder()).toEqual([]);
  });

  it("is gone when the program of the run cannot be started", async () => {
    const program = join(place.root, "no-program");
    const runtime = place.borosStartedAgain({ runner: () => ({ program, args: [] }) });
    await expect(runtime.start(place.askFor("look"))).rejects.toThrow(`spawn ${program} ENOENT`);
    expect(place.leftInTemporaryFolder()).toEqual([]);
  });

  it("is told as a trouble when it cannot be removed after the program of the run could not be started", async () => {
    const troubles = new RecordedTroubles();
    const program = join(place.root, "no-program");
    const request = place.askFor("look");
    const own = place.temporaryFolderOf(request.run);
    vi.spyOn(process, "getuid").mockReturnValue(statSync(place.root).uid + 1);

    const runtime = place.borosStartedAgain({ runner: () => ({ program, args: [] }), troubles });
    await expect(runtime.start(request)).rejects.toThrow(`spawn ${program} ENOENT`);
    expect(existsSync(own)).toBe(true);
    const refusal = refusalOfTemporaryFolder(own, "a folder of another user");
    expect(troubles.told).toEqual([troubleOfTemporaryFolder(request.run, refusal)]);
  });

  it.each<[string, (runtime: ProcessRuntime, request: RunRequest) => Promise<void>]>([
    ["stopped", (runtime, { run }) => runtime.stop(run)],
    ["ended for now", (runtime, { run }) => runtime.endForNow(run)],
  ])("is gone once the run is %s", async (_how, end) => {
    const request = place.askFor("close look hang");
    const waited = Promise.allSettled([place.borosStartedAgain().start(request)]);
    await place.waitForNote(request, "found");
    expect(place.leftInTemporaryFolder()).toHaveLength(1);

    await end(place.borosStartedAgain(), request);
    expect(place.leftInTemporaryFolder()).toEqual([]);
    await waited;
    expect(place.leftInTemporaryFolder()).toEqual([]);
  });
});

const EACH_LOOK_AT_A_RUN_THAT_ENDED: [
  string,
  (runtime: ProcessRuntime, request: RunRequest) => Promise<unknown>,
][] = [
  ["looked for", (runtime, { run }) => runtime.resume(run)],
  ["stopped", (runtime, { run }) => runtime.stop(run)],
  ["ended for now", (runtime, { run }) => runtime.endForNow(run)],
];

describe("the temporary folder that a dead boros left", () => {
  it.each(EACH_LOOK_AT_A_RUN_THAT_ENDED)("is gone once its run, which ended, is %s", async (_how, act) => {
    const request = place.askFor("look");
    const report = await place.borosStartedAgain().start(request);
    place.leaveTemporaryFolderOf(request.run);

    await act(place.borosStartedAgain(), request);
    expect(place.leftInTemporaryFolder()).toEqual([]);
    expect(await place.borosStartedAgain().resume(request.run)).toEqual(report);
  });

  it("stays while its run, which was told to stop, has not ended, though the run is asked for again", async () => {
    const { run, ...rest } = place.askFor("look");
    const runtime = place.borosStartedAgain();
    const dir = runtime.folderOfRun(run);
    await startJob(dir, nodeJob(DEAF_JOB, [dir]));
    try {
      place.leaveTemporaryFolderOf(run);
      markStopped(dir);
      await expect(runtime.start({ run, ...rest })).rejects.toThrow("was stopped and does not start");
      expect(place.leftInTemporaryFolder()).toHaveLength(1);
      expect(await isUnderWay(dir)).toBe(true);
    } finally {
      await reapJob(dir);
    }
  });
});

describe("a process that a run left, which goes on writing in its temporary folder", () => {
  async function writerNotedBy(request: RunRequest): Promise<number> {
    return Number(readFileSync(await place.waitForNote(request, "writer"), "utf8"));
  }

  async function leaveLostRunOfDeadBoros(request: RunRequest): Promise<number> {
    const dir = place.borosStartedAgain().folderOfRun(request.run);
    const own = place.temporaryFolderOf(request.run);
    for (const folder of [dir, own]) mkdirSync(folder, { recursive: true });
    writeRequestAllAtOnce(join(dir, REQUEST_FILE), request);
    await startJob(dir, { ...nodeJob(RUNNER, [dir]), env: { ...process.env, TMPDIR: own } });
    const writer = await writerNotedBy(request);
    await expect.poll(async () => (await inspectJob(dir)).state, { timeout: 20_000 }).toBe("lost");
    expect(await startOf(writer)).toBeDefined();
    return writer;
  }

  it("is ended before the folder goes, when the run answered", async () => {
    const request = place.askFor("writer");
    expect(await kindOfEnding(place.borosStartedAgain(), request)).toBe("answered");
    expect(await startOf(await writerNotedBy(request))).toBeUndefined();
    expect(place.leftInTemporaryFolder()).toEqual([]);
  });

  it.each(EACH_LOOK_AT_A_RUN_THAT_ENDED)(
    "is ended before the folder goes, when the run was lost and is %s",
    async (_how, act) => {
      const request = place.askFor("writer die");
      const writer = await leaveLostRunOfDeadBoros(request);
      await act(place.borosStartedAgain(), request);
      expect(await startOf(writer)).toBeUndefined();
      expect(place.leftInTemporaryFolder()).toEqual([]);
    },
  );

  it("is ended before the folder is made anew, when the run was lost and is started again", async () => {
    const request = place.askFor("writer die");
    const writer = await leaveLostRunOfDeadBoros(request);
    await place.borosStartedAgain().start({ ...request, instructions: "look" });
    expect(await startOf(writer)).toBeUndefined();
    expect(readTemporaryFolderFoundBy(request).names).toEqual([]);
    expect(place.leftInTemporaryFolder()).toEqual([]);
  });
});

describe("a run that puts a link in the place of its temporary folder", () => {
  function expectLinkAndTargetUntouched(link: string, { workspace }: RunRequest): void {
    const target = join(workspace.path, TARGET_OF_LINK);
    expect(readlinkSync(link)).toBe(target);
    expect(readdirSync(target)).toEqual(["kept"]);
    expect(readFileSync(join(target, "kept"), "utf8")).toBe("as it was");
  }

  it("is still answered, and the link is told as a trouble that ended until a later removal goes well", async () => {
    const troubles = new RecordedTroubles();
    const request = place.askFor("link");
    const link = place.temporaryFolderOf(request.run);
    const trouble = troubleOfTemporaryFolder(request.run, refusalOfTemporaryFolder(link, "a link"));

    const report = await place.borosStartedAgain({ troubles }).start(request);
    expect(report.ending.kind).toBe("answered");
    expectLinkAndTargetUntouched(link, request);
    expect(troubles.told).toContainEqual(trouble);
    expect(troubles.kindOfEachSubject.get(trouble.about)).toBe("ended");

    expect(await place.borosStartedAgain({ troubles }).resume(request.run)).toEqual(report);
    expect(troubles.lastToldOf(trouble.about)).toEqual(trouble.wrong);
    unlinkSync(link);
    expect(await place.borosStartedAgain({ troubles }).resume(request.run)).toEqual(report);
    expect(troubles.lastToldOf(trouble.about)).toEqual([]);
  });

  it("is still ended when it is stopped, and the link is told as a trouble", async () => {
    const troubles = new RecordedTroubles();
    const request = place.askFor("link hang");
    const link = place.temporaryFolderOf(request.run);
    const waited = place.borosStartedAgain().start(request);
    await place.waitForNote(request, "linked");

    const stopping = place.borosStartedAgain({ troubles });
    await stopping.stop(request.run);
    expect(await stopping.underWay()).toEqual([]);
    expect((await waited).ending).toEqual({ kind: "failed", why: "The run was stopped." });
    expectLinkAndTargetUntouched(link, request);
    expect(troubles.told).toEqual([
      troubleOfTemporaryFolder(request.run, refusalOfTemporaryFolder(link, "a link")),
    ]);
  });
});
