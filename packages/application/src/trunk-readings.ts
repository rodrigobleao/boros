import type { CommitId, StreamId } from "@boros/kernel";
import type { ProjectConfig } from "./project.ts";

export interface TrunkReadings {
  trunkHead(project: ProjectConfig): Promise<CommitId>;
  trunkFile(project: ProjectConfig, path: string, commit?: CommitId): Promise<string | undefined>;
  patchBroughtIntoTrunk(project: ProjectConfig, stream: StreamId, merged: CommitId): Promise<string>;
}
