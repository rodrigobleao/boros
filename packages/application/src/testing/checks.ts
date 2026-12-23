import type { CommitId, GateOutcome } from "@boros/kernel";
import type { ProjectConfig } from "../project.ts";
import type { RemoteChecks } from "../remote-checks.ts";

/** Checks at a remote that exist only in memory: they say what a test tells them to, and write down what they were asked. */
export class FakeChecks implements RemoteChecks {
  /** The commits that were judged, in order. */
  readonly judged: CommitId[] = [];
  /** What the checks say of each commit. They pass unless a test says otherwise. */
  onChecks: (commit: CommitId) => GateOutcome = () => ({ kind: "passed" });

  async judge(_project: ProjectConfig, commit: CommitId): Promise<GateOutcome> {
    this.judged.push(commit);
    return this.onChecks(commit);
  }
}
