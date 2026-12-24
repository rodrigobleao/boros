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

let worlds = 0;

/** A data folder with the runs and the gates laid out as the cli wires them. */
function dataFolder() {
  const dataDir = join(root, `data-${++worlds}`);
  // A new instance over the same folders is what a boros that starts again is.
  const runtime = () => new ProcessRuntime(join(dataDir, "runs"), (dir) => nodeJob("unused.ts", [dir]));
  const gates = () => new CommandGates(join(dataDir, "evidence"));
  const leftovers = () => leftoversOf(dataDir, runtime(), gates());
  // The first run and round of a stream unless told: a stream taken up again makes more.
  const runOf = (stream: StreamId, made = 1) =>
    runtime().folderOf({ stream, id: EffectIdSchema.parse(`run-${made}`) });
  const roundOf = (stream: StreamId, made = 1) =>
    gates().folderOf({ stream, id: EffectIdSchema.parse(`round-${made}`) });
  const gateOf = (stream: StreamId, made = 1) => join(roundOf(stream, made), "1-lint");
  return { dataDir, runtime, gates, leftovers, runOf, roundOf, gateOf };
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
  const { dataDir, runtime, gates, leftovers, runOf, roundOf, gateOf } = dataFolder();
  const made = new Map<StreamId, number>();
  return {
    leftovers: leftovers(),
    underWay: underWayOf(runtime(), gates()),
    leave: async (stream) => {
      const times = (made.get(stream) ?? 0) + 1;
      made.set(stream, times);
      endedJob(runOf(stream, times));
      endedJob(gateOf(stream, times));
      // The mark that a round was stopped is in the folder of the round, beside its gates.
      writeFileSync(join(roundOf(stream, times), "stopped"), "");
    },
    holds: async (stream) =>
      ["runs", "evidence", "removing"].some((folder) => existsSync(join(dataDir, folder, stream))),
    // By hand, as a removal that died right after it moved the runs aside leaves it. The run was
    // starting, as one that a killed boros had just spawned: where runs are looked for, it would be under way.
    cutShort: async (stream, afterDays) => {
      mkdirSync(join(dataDir, "removed"), { recursive: true });
      const removal = { afterDays, runs: ["run-1"], rounds: ["round-1"] };
      writeFileSync(join(dataDir, "removed", `${stream}.json`), JSON.stringify({ removals: [removal] }));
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

  it("are told to the history of a stream as the folders that each removal took, with its days, and no other", async () => {
    const { dataDir, leftovers, runOf, roundOf, gateOf } = dataFolder();
    endedJob(runOf(stream));
    endedJob(gateOf(stream));
    expect(evidenceShown(dataDir, stream)).toEqual([]);

    await leftovers().remove(stream, 45);
    // The stream is taken up again, and its new run is no part of the removal.
    endedJob(runOf(stream, 2));
    const first = [
      { folder: runOf(stream), afterDays: 45 },
      { folder: dirname(gateOf(stream)), afterDays: 45 },
    ];
    expect(evidenceShown(dataDir, stream)).toEqual(first);
    expect(await leftovers().statusOf(stream)).toEqual({ status: "kept" });
    await leftovers().remove(stream, 60);
    // Cut short in turn: what the second removal took is still there, with its days.
    mkdirSync(runOf(stream, 2), { recursive: true });
    expect(await leftovers().statusOf(stream)).toEqual({ status: "removing", afterDays: 60 });
    const second = [...first, { folder: runOf(stream, 2), afterDays: 60 }];
    expect(evidenceShown(dataDir, stream)).toEqual(second);
    endedJob(gateOf(stream, 3));
    await leftovers().remove(stream, 90);
    expect(evidenceShown(dataDir, stream)).toEqual([
      ...second,
      { folder: roundOf(stream, 3), afterDays: 90 },
    ]);
    expect(evidenceShown(dataDir, other)).toEqual([]);
  });

  it.each([
    ["runs", (made: ReturnType<typeof dataFolder>) => made.runOf(stream)],
    ["evidence", (made: ReturnType<typeof dataFolder>) => made.roundOf(stream)],
    ["removing", (made: ReturnType<typeof dataFolder>) => join(made.dataDir, "removing", stream, "runs")],
  ])(
    "say that a removal is still to be finished while what it took is left in %s alone, and finish it",
    async (_where, folderOf) => {
      const made = dataFolder();
      endedJob(made.runOf(stream));
      endedJob(made.gateOf(stream));
      await made.leftovers().remove(stream, 45);
      // What a removal that died there leaves: the record, and this folder that it took not yet deleted.
      const folder = folderOf(made);
      mkdirSync(folder, { recursive: true });

      expect(await made.leftovers().statusOf(stream)).toEqual({ status: "removing", afterDays: 45 });
      await made.leftovers().remove(stream, 30);
      expect(existsSync(folder)).toBe(false);
      expect(await made.leftovers().statusOf(stream)).toEqual({ status: "removed", afterDays: 45 });
    },
  );
});
