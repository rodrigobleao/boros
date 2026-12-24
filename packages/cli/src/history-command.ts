import { type Application, type ProjectConfig, streamOf } from "@boros/application";
import type { StreamId } from "@boros/kernel";
import { historyLines } from "./history.ts";
import { evidenceShown } from "./leftovers.ts";

/**
 * What `boros history` prints of a stream of a project: every event of its log and, where a line
 * points at a folder of the stream that was removed, that it was. Nothing when the project has no
 * such stream.
 */
export async function historyOf(
  app: Pick<Application, "store" | "troubles" | "leftovers">,
  project: ProjectConfig,
  dataDir: string,
  stream: StreamId,
): Promise<string[] | undefined> {
  const found = await streamOf(app, project, stream);
  if (!found) return undefined;
  return historyLines(found.history, await evidenceShown(app.leftovers, dataDir, stream));
}
