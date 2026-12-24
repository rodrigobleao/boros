import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Leftovers, LeftoversStatus } from "@boros/application";
import type { CommandGates } from "@boros/gates-command";
import { readJson, writeWhole } from "@boros/jobs";
import { type StreamId, StreamIdSchema } from "@boros/kernel";
import type { ProcessRuntime } from "@boros/runtime-process";
import { z } from "zod";
import { EVIDENCE_FOLDER, REMOVED_FOLDER, REMOVING_FOLDER, RUNS_FOLDER } from "./constants.ts";
import { EVIDENCE_KEPT, type EvidenceShown } from "./history-evidence.ts";

/** What the record of a removal says: after how many days of the policy of that time it was made. */
const RemovalSchema = z.strictObject({ afterDays: z.number().int().nonnegative() });

/**
 * What the runs and the gates of each stream left in the data folder, each part removed by the
 * adapter that laid it out. The record that a stream's leftovers were removed, and after how many
 * days, is a file of its own in the data folder, written before anything is moved: `boros history`
 * reads it later without the policy, which may have changed since. The folders are moved aside, to a
 * place of the data folder where nothing looks for jobs, and deleted there. The removal is whole once
 * the record is there and none of those folders is, either where the jobs are or aside: until then it
 * is to be finished, and is asked again.
 */
export function leftoversOf(dataDir: string, runtime: ProcessRuntime, gates: CommandGates): Leftovers {
  const recordOf = (stream: string) => join(dataDir, REMOVED_FOLDER, `${StreamIdSchema.parse(stream)}.json`);
  const asideOf = (stream: StreamId) => join(dataDir, REMOVING_FOLDER, stream);
  return {
    async remove(stream, afterDays) {
      const id = StreamIdSchema.parse(stream);
      const removal = RemovalSchema.parse({ afterDays });
      const record = recordOf(id);
      if (!RemovalSchema.safeParse(readJson(record)).success) {
        mkdirSync(join(dataDir, REMOVED_FOLDER), { recursive: true });
        writeWhole(record, removal);
      }
      // One place aside serves both, in turn: each deletes first what a removal that was cut short
      // left there, and leaves nothing there when it ends.
      const aside = asideOf(id);
      runtime.removeStream(id, aside);
      gates.removeStream(id, aside);
    },
    async statusOf(stream): Promise<LeftoversStatus> {
      const removal = RemovalSchema.safeParse(readJson(recordOf(stream)));
      if (!removal.success) return { status: "kept" };
      const left = [runtime.folderOfStream(stream), gates.folderOfStream(stream), asideOf(stream)];
      return { status: left.some((folder) => existsSync(folder)) ? "removing" : "removed", ...removal.data };
    },
  };
}

/**
 * What the history of a stream is to say of what its runs and gates left: kept, or removed after the
 * days of the record, with the folders of the stream under the runs and the evidence of the data folder.
 * A removal that was cut short is told as removed: some of it may be gone, and the next pass ends it.
 */
export async function evidenceShown(
  leftovers: Leftovers,
  dataDir: string,
  stream: StreamId,
): Promise<EvidenceShown> {
  const status = await leftovers.statusOf(stream);
  if (status.status === "kept") return EVIDENCE_KEPT;
  const folders = [resolve(dataDir, RUNS_FOLDER, stream), resolve(dataDir, EVIDENCE_FOLDER, stream)];
  return { status: "removed", afterDays: status.afterDays, folders };
}
