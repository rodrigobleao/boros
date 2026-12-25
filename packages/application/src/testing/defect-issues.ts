import type { Place, StreamId } from "@boros/kernel";
import type { DefectIssues, DefectsInTrunk } from "../defect-issue.ts";
import type { ProjectConfig } from "../project.ts";

export class FakeDefectIssues implements DefectIssues {
  readonly held = new Map<StreamId, DefectsInTrunk>();
  onOpen: (defects: DefectsInTrunk) => void = () => {};

  static placeOf(stream: StreamId): Place {
    return { address: `https://forge.test/issues/${stream}` };
  }

  async openDefectIssue(project: ProjectConfig, defects: DefectsInTrunk): Promise<Place | undefined> {
    if (project.issues === undefined) return undefined;
    this.onOpen(defects);
    if (!this.held.has(defects.stream)) this.held.set(defects.stream, defects);
    return FakeDefectIssues.placeOf(defects.stream);
  }
}
