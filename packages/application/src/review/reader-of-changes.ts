import type { StreamId } from "@boros/kernel";
import type { ProjectConfig } from "../project/project.ts";
import type { CompareWithApprovedChange } from "./approved-comparison.ts";

export interface ReaderOfChanges {
  compareWithApprovedChange: CompareWithApprovedChange;
  pathsChangedBySeal(project: ProjectConfig, stream: StreamId, ask: number): Promise<string[]>;
}
