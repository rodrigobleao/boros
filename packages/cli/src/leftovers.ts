import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Leftovers, LeftoversStatus } from "@boros/application";
import type { CommandGates } from "@boros/gates-command";
import { foldersIn, readJson, writeWhole } from "@boros/jobs";
import { type StreamId, StreamIdSchema } from "@boros/kernel";
import type { ProcessRuntime } from "@boros/runtime-process";
import { z } from "zod";
import { EVIDENCE_FOLDER, REMOVED_FOLDER, REMOVING_FOLDER, RUNS_FOLDER } from "./constants.ts";
import type { EvidenceShown } from "./history-evidence.ts";

/** One removal of what a stream left: after how many days of the policy of that time, and the folders it took. */
const RemovalSchema = z.strictObject({
  afterDays: z.number().int().nonnegative(),
  /** The folders of runs and of rounds of gates, by name, under those of the stream. */
  runs: z.array(z.string().min(1)),
  rounds: z.array(z.string().min(1)),
});

/** The record of the removals of what a stream left, in the order they were made. */
const RecordSchema = z.strictObject({ removals: z.array(RemovalSchema).min(1) });

type Removal = z.infer<typeof RemovalSchema>;

function recordOf(dataDir: string, stream: StreamId): string {
  return join(dataDir, REMOVED_FOLDER, `${StreamIdSchema.parse(stream)}.json`);
}

/** The removals that the record of a stream holds. None when there is no record, or none that can be read. */
function removalsOf(dataDir: string, stream: StreamId): Removal[] {
  const record = RecordSchema.safeParse(readJson(recordOf(dataDir, stream)));
  return record.success ? record.data.removals : [];
}

/**
 * What the runs and the gates of each stream left in the data folder, each part removed by the
 * adapter that laid it out. The record of each removal of a stream, with its days and the folders
 * that it took, is a file of its own in the data folder, written before anything is moved: `boros
 * history` reads it later without the policy, which may have changed since. The folders are moved
 * aside, to a place of the data folder where nothing looks for jobs, and deleted there. A removal is
 * whole once none of the folders it took is left, either where the jobs are or aside: until then it
 * is to be finished, and is asked again. A stream that is taken up again after a removal, as one
 * that was cancelled may be, leaves new folders, which no removal took: they are kept until a
 * removal takes them in turn, with days of its own.
 */
export function leftoversOf(dataDir: string, runtime: ProcessRuntime, gates: CommandGates): Leftovers {
  const asideOf = (stream: StreamId) => join(dataDir, REMOVING_FOLDER, stream);
  /** The folders of runs and rounds of the stream that are where the jobs are, by name. */
  const present = (stream: StreamId) => ({
    runs: foldersIn(runtime.folderOfStream(stream)),
    rounds: foldersIn(gates.folderOfStream(stream)),
  });
  return {
    async remove(stream, afterDays) {
      const id = StreamIdSchema.parse(stream);
      const removals = removalsOf(dataDir, id);
      const taken = new Set(removals.flatMap((removal) => [...removal.runs, ...removal.rounds]));
      const { runs, rounds } = present(id);
      const removal = RemovalSchema.parse({
        afterDays,
        runs: runs.filter((name) => !taken.has(name)),
        rounds: rounds.filter((name) => !taken.has(name)),
      });
      // A removal that is asked again finishes the one before it and records nothing, unless it
      // finds folders that none took.
      if (removals.length === 0 || removal.runs.length + removal.rounds.length > 0) {
        mkdirSync(join(dataDir, REMOVED_FOLDER), { recursive: true });
        writeWhole(recordOf(dataDir, id), { removals: [...removals, removal] });
      }
      // One place aside serves both, in turn: each deletes first what a removal that was cut short
      // left there, and leaves nothing there when it ends.
      const aside = asideOf(id);
      runtime.removeStream(id, aside);
      gates.removeStream(id, aside);
    },
    async statusOf(stream): Promise<LeftoversStatus> {
      const removals = removalsOf(dataDir, stream);
      const last = removals.at(-1);
      if (last === undefined) return { status: "kept" };
      const taken = new Set(removals.flatMap((removal) => [...removal.runs, ...removal.rounds]));
      const { runs, rounds } = present(stream);
      const left = [...runs, ...rounds];
      if (existsSync(asideOf(stream)) || left.some((name) => taken.has(name))) {
        return { status: "removing", afterDays: last.afterDays };
      }
      return left.length > 0 ? { status: "kept" } : { status: "removed", afterDays: last.afterDays };
    },
  };
}

/**
 * What the history of a stream is to say of what its runs and gates left: each folder of a run or a
 * round that a removal took, under the runs and the evidence of the data folder, with the days of
 * that removal. A removal that was cut short is told as made: some of it may be gone, and the next
 * pass ends it. A folder that no removal took is not among them.
 */
export function evidenceShown(dataDir: string, stream: StreamId): EvidenceShown {
  return removalsOf(dataDir, stream).flatMap(({ afterDays, runs, rounds }) => [
    ...runs.map((name) => ({ folder: resolve(dataDir, RUNS_FOLDER, stream, name), afterDays })),
    ...rounds.map((name) => ({ folder: resolve(dataDir, EVIDENCE_FOLDER, stream, name), afterDays })),
  ]);
}
