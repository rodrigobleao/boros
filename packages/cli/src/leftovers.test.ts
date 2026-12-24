import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describeLeftovers } from "@boros/application/testing";
import { CommandGates } from "@boros/gates-command";
import { nodeJob } from "@boros/jobs";
import { EffectIdSchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { ProcessRuntime } from "@boros/runtime-process";
import { afterAll, describe, expect, it } from "vitest";
import { underWayOf } from "./compose.ts";
import { evidenceShown, leftoversOf } from "./leftovers.ts";

const root = mkdtempSync(join(tmpdir(), "boros-leftovers-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const RUN = EffectIdSchema.parse("run-1");
const ROUND = EffectIdSchema.parse("round-1");

let worlds = 0;

/** A data folder with the runs and the gates laid out as the cli wires them. */
function dataFolder() {
  const dataDir = join(root, `data-${++worlds}`);
  // A new instance over the same folders is what a boros that starts again is.
  const runtime = () => new ProcessRuntime(join(dataDir, "runs"), (dir) => nodeJob("unused.ts", [dir]));
  const gates = () => new CommandGates(join(dataDir, "evidence"));
  const leftovers = () => leftoversOf(dataDir, runtime(), gates());
  const runOf = (stream: StreamId) => runtime().folderOf({ stream, id: RUN });
  const gateOf = (stream: StreamId) => join(gates().folderOf({ stream, id: ROUND }), "1-lint");
  return { dataDir, runtime, gates, leftovers, runOf, gateOf };
}

/** Writes the files of a job that ended, with what a sandbox leaves in its own temporary folder. */
function endedJob(dir: string): void {
  mkdirSync(join(dir, "tmp"), { recursive: true });
  writeFileSync(join(dir, "output.log"), "what it printed\n");
  writeFileSync(join(dir, "result.json"), "{}");
  writeFileSync(join(dir, "tmp", "scratch"), "left by a killed command");
}

/** The folders that are walked for jobs, as `boros stop` walks them: a run is `stream/run`, a gate is `stream/round/gate`. */
function jobFolders(dataDir: string): string[] {
  const at = (dir: string, depth: number): string[] => {
    if (depth === 0) return [dir];
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => at(join(dir, entry.name), depth - 1));
  };
  return [...at(join(dataDir, "runs"), 2), ...at(join(dataDir, "evidence"), 3)];
}

describeLeftovers("the runs in processes and the gates as commands, as the cli wires them", () => {
  const { dataDir, runtime, gates, leftovers, runOf, gateOf } = dataFolder();
  return {
    leftovers: leftovers(),
    underWay: underWayOf(runtime(), gates()),
    leave: async (stream) => {
      endedJob(runOf(stream));
      endedJob(gateOf(stream));
      // The mark that a round was stopped is in the folder of the round, beside its gates.
      writeFileSync(join(gates().folderOf({ stream, id: ROUND }), "stopped"), "");
    },
    holds: async (stream) =>
      ["runs", "evidence", "removing"].some((folder) => existsSync(join(dataDir, folder, stream))),
    // By hand, as a removal that died right after it moved the runs aside leaves it. The run was
    // starting, as one that a killed boros had just spawned: where runs are looked for, it would be under way.
    cutShort: async (stream, afterDays) => {
      mkdirSync(join(dataDir, "removed"), { recursive: true });
      writeFileSync(join(dataDir, "removed", `${stream}.json`), JSON.stringify({ afterDays }));
      rmSync(join(runOf(stream), "result.json"));
      writeFileSync(join(runOf(stream), "spawned"), "");
      mkdirSync(join(dataDir, "removing"), { recursive: true });
      renameSync(join(dataDir, "runs", stream), join(dataDir, "removing", stream));
    },
    again: leftovers,
  };
});

describe("the leftovers in the data folder", () => {
  const stream = StreamIdSchema.parse("books");
  const other = StreamIdSchema.parse("maps");

  it("keep the record of a removal in a file of the data folder, outside the folders of the jobs", async () => {
    const { dataDir, leftovers, runOf } = dataFolder();
    endedJob(runOf(stream));

    await leftovers().remove(stream, 30);
    expect(readdirSync(join(dataDir, "removed"))).toEqual(["books.json"]);
    expect(readdirSync(dataDir).sort()).toEqual(["removed", "removing", "runs"]);
    expect(readdirSync(join(dataDir, "runs"))).toEqual([]);
    expect(readdirSync(join(dataDir, "removing"))).toEqual([]);
  });

  it("leave nothing of a removal that was cut short where the jobs are looked for", async () => {
    const { dataDir, leftovers, runOf, gateOf } = dataFolder();
    for (const each of [stream, other]) {
      endedJob(runOf(each));
      endedJob(gateOf(each));
    }
    mkdirSync(join(dataDir, "removing"), { recursive: true });
    renameSync(join(dataDir, "runs", stream), join(dataDir, "removing", stream));

    expect(jobFolders(dataDir)).toEqual([runOf(other), gateOf(stream), gateOf(other)]);
    await leftovers().remove(stream, 30);
    expect(jobFolders(dataDir)).toEqual([runOf(other), gateOf(other)]);
    expect(existsSync(join(dataDir, "removing", stream))).toBe(false);
  });

  it("refuse a name that is no stream, as the one that would name all the streams, or days that are no number of days, and touch nothing", async () => {
    const { dataDir, leftovers, runOf } = dataFolder();
    endedJob(runOf(other));
    const all = leftovers();

    await expect(Reflect.apply(all.remove, all, [".", 30])).rejects.toThrow();
    await expect(Reflect.apply(all.statusOf, all, [".."])).rejects.toThrow();
    await expect(all.remove(stream, -1)).rejects.toThrow();
    await expect(all.remove(stream, 1.5)).rejects.toThrow();
    expect(existsSync(runOf(other))).toBe(true);
    expect(existsSync(join(dataDir, "removed"))).toBe(false);
  });

  it("are told to the history of a stream as kept until they are removed, then with the days of the record and the folders of the stream", async () => {
    const { dataDir, leftovers, runOf, gateOf } = dataFolder();
    expect(await evidenceShown(leftovers(), dataDir, stream)).toEqual({ status: "kept" });

    await leftovers().remove(stream, 45);
    const folders = [dirname(runOf(stream)), dirname(dirname(gateOf(stream)))];
    expect(await evidenceShown(leftovers(), dataDir, stream)).toEqual({
      status: "removed",
      afterDays: 45,
      folders,
    });
    expect(await evidenceShown(leftovers(), dataDir, other)).toEqual({ status: "kept" });
  });

  it.each(["runs", "evidence", "removing"])(
    "say that a removal is still to be finished while anything of the stream is left in %s alone, and finish it",
    async (folder) => {
      const { dataDir, leftovers } = dataFolder();
      await leftovers().remove(stream, 45);
      // What a removal that died there leaves: the record, and this folder of the stream not yet deleted.
      mkdirSync(join(dataDir, folder, stream, "round-1"), { recursive: true });

      expect(await leftovers().statusOf(stream)).toEqual({ status: "removing", afterDays: 45 });
      await leftovers().remove(stream, 30);
      expect(existsSync(join(dataDir, folder, stream))).toBe(false);
      expect(await leftovers().statusOf(stream)).toEqual({ status: "removed", afterDays: 45 });
    },
  );
});
