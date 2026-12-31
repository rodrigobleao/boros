import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { RunRequest } from "@boros/application";
import { RecordedTroubles } from "@boros/application/testing";
import { nodeJob } from "@boros/jobs";
import { describe, expect, it, vi } from "vitest";
import type { ProcessRuntime } from "../process-runtime.ts";
import {
  LEFT_BY_RUN,
  noteOfRun,
  readTemporaryFolderFoundBy,
  TARGET_OF_LINK,
} from "../testing/notes-of-run.ts";
import {
  placeOfRuns,
  RUNNER,
  refusalOfTemporaryFolder,
  troubleOfTemporaryFolder,
} from "../testing/place-of-runs.ts";

const LONGEST_SOCKET_PATH_OF_MACOS_BYTES = 104;

const place = placeOfRuns();

describe("the temporary folder that a run is given", () => {
  it("is of that run alone, beside one of another id, stream or data folder, and the end of the others leaves it", async () => {
    const lasting = place.askFor("look await", { id: "run-1" });
    const otherData = place.borosStartedAgain({ dataFolder: join(place.root, "other-data") });
    const others: [ProcessRuntime, RunRequest][] = [
      [place.borosStartedAgain(), place.askFor("look", { id: "run-2" })],
      [place.borosStartedAgain(), place.askFor("look", { id: "run-1", stream: "stream-2" })],
      [otherData, place.askFor("look", { id: "run-1" })],
    ];
    const waited = place.borosStartedAgain().start(lasting);
    await place.waitForNote(lasting, "found");
    await Promise.all(others.map(([runtime, request]) => runtime.start(request)));

    const found = [lasting, ...others.map(([, request]) => request)].map(readTemporaryFolderFoundBy);
    expect(new Set(found.map(({ path }) => path)).size).toBe(4);
    expect(new Set(found.map(({ path }) => dirname(path)))).toEqual(new Set([place.temporary]));
    expect(found.flatMap(({ names }) => names)).toEqual([]);
    const own = place.temporaryFolderOf(lasting.run);
    expect(found[0]?.path).toBe(own);
    expect(place.leftInTemporaryFolder().map((name) => join(place.temporary, name))).toEqual([own]);
    expect(readdirSync(own)).toEqual([LEFT_BY_RUN]);

    writeFileSync(noteOfRun(lasting, "go"), "");
    expect((await waited).ending.kind).toBe("answered");
    expect(place.leftInTemporaryFolder()).toEqual([]);
  });

  it("is named by TMPDIR beside the other variables of boros, or beside those of its command, whatever these say", async () => {
    vi.stubEnv("GIVEN_BY", "boros");
    const plain = place.askFor("variables");
    await place.borosStartedAgain().start(plain);
    const env = { TMPDIR: "/elsewhere", GIVEN_BY: "the command" };
    const told = place.askFor("variables");
    await place.borosStartedAgain({ runner: (dir) => ({ ...nodeJob(RUNNER, [dir]), env }) }).start(told);

    const variablesOf = (asked: typeof plain) =>
      JSON.parse(readFileSync(noteOfRun(asked, "variables"), "utf8"));
    expect(variablesOf(plain)).toMatchObject({
      GIVEN_BY: "boros",
      TMPDIR: place.temporaryFolderOf(plain.run),
    });
    expect(variablesOf(told)).toMatchObject({
      GIVEN_BY: "the command",
      TMPDIR: place.temporaryFolderOf(told.run),
    });
  });

  it("is empty for a run that is started again under its name, whatever a dead boros left there", async () => {
    const lost = place.askFor("look die");
    await expect(place.borosStartedAgain().start(lost)).rejects.toThrow("ended without a report");
    place.leaveTemporaryFolderOf(lost.run);

    await place.borosStartedAgain().start({ ...lost, instructions: "look" });
    expect(readTemporaryFolderFoundBy(lost).names).toEqual([]);
    expect(place.leftInTemporaryFolder()).toEqual([]);
  });

  it("stays as it is while the run goes on and another boros looks for it", async () => {
    const lasting = place.askFor("look await look");
    const waited = place.borosStartedAgain().start(lasting);
    await place.waitForNote(lasting, "found");
    const startedAgain = place.borosStartedAgain();
    const found = startedAgain.resume(lasting.run);
    expect(await startedAgain.underWay()).toEqual([lasting.run]);
    writeFileSync(noteOfRun(lasting, "go"), "");

    expect(await found).toEqual(await waited);
    expect(readTemporaryFolderFoundBy(lasting).names).toEqual([LEFT_BY_RUN]);
    expect(place.leftInTemporaryFolder()).toEqual([]);
  });

  it("holds a socket that a program listens on, however long the data folder, the stream and the run are named", async () => {
    const dataFolder = join(place.root, "data-folder-".repeat(8));
    const names = { id: "run-with-a-long-name-".repeat(2), stream: "stream-with-a-long-name-".repeat(2) };
    const request = place.askFor("listen", names);
    const runtime = place.borosStartedAgain({ dataFolder });
    const inFolderOfRun = join(runtime.folderOfRun(request.run), "run.sock");
    expect(inFolderOfRun.length).toBeGreaterThan(LONGEST_SOCKET_PATH_OF_MACOS_BYTES);

    expect((await runtime.start(request)).ending).toEqual({
      kind: "answered",
      answer: { status: "done", summary: "listen" },
    });
  });
});

describe("what is found under the name of the temporary folder of a run that starts", () => {
  it.each<[string, (path: string, target: string) => void, (path: string, target: string) => void]>([
    [
      "a link",
      (path, target) => symlinkSync(target, path),
      (path, target) => expect(readlinkSync(path)).toBe(target),
    ],
    [
      "not a folder",
      (path) => writeFileSync(path, "of someone"),
      (path) => expect(readFileSync(path, "utf8")).toBe("of someone"),
    ],
    [
      "a folder of another user",
      (path) => {
        mkdirSync(path);
        writeFileSync(join(path, "kept"), "as it was");
        vi.spyOn(process, "getuid").mockReturnValue(lstatSync(path).uid + 1);
      },
      (path) => expect(readdirSync(path)).toEqual(["kept"]),
    ],
  ])(
    "keeps the run from starting when it is %s, is named, and is left as it is",
    async (what, leave, expectLeft) => {
      const troubles = new RecordedTroubles();
      const request = place.askFor("look");
      const target = join(request.workspace.path, TARGET_OF_LINK);
      const path = place.temporaryFolderOf(request.run);
      chmodSync(target, 0o750);
      leave(path, target);
      const refusal = refusalOfTemporaryFolder(path, what);

      await expect(place.borosStartedAgain({ troubles }).start(request)).rejects.toThrow(new Error(refusal));
      expectLeft(path, target);
      expect(readFileSync(join(target, "kept"), "utf8")).toBe("as it was");
      expect(statSync(target).mode & 0o777).toBe(0o750);
      expect(readdirSync(request.workspace.path)).toEqual([TARGET_OF_LINK]);
      expect(troubles.told).toEqual([troubleOfTemporaryFolder(request.run, refusal)]);
    },
  );
});
