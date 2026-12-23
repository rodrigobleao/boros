import type { CommitId, GateOutcome } from "@boros/kernel";
import type { ProjectConfig } from "../project.ts";
import type { RemoteChecks } from "../remote-checks.ts";

/** A check that the remote ran on a commit, and how it ended: well, refusing the work and why, or never. */
export type RanCheck =
  | { readonly kind: "ended-well"; readonly name: string }
  | { readonly kind: "refused"; readonly name: string; readonly why: string }
  | { readonly kind: "never-ends"; readonly name: string };

/** The name that a refusal bears when no check can be named for it, as the adapter names it. */
const NO_CHECK = "checks";

/**
 * What the port promises of checks that ended as they did. A check that never ends is refused at
 * once: the double has no clock to wait on, and waiting longer would not end it.
 */
function outcomeOf(commit: CommitId, checks: readonly RanCheck[]): GateOutcome {
  if (checks.length === 0) {
    return {
      kind: "failed",
      gate: NO_CHECK,
      detail: `No check was started at the remote for the commit ${commit}.`,
    };
  }
  // The adapter reads the checks in the order of their names, so the one named is the first by name.
  const named = [...checks].sort((one, other) => one.name.localeCompare(other.name));
  for (const check of named) {
    if (check.kind === "refused") {
      return {
        kind: "failed",
        gate: check.name,
        detail: `The check ${check.name} refused the work:\n${check.why}`,
      };
    }
  }
  const endless = named.find((check) => check.kind === "never-ends");
  if (endless)
    return { kind: "failed", gate: endless.name, detail: `The check ${endless.name} never ended.` };
  return { kind: "passed" };
}

/** Checks at a remote that exist only in memory: they say what a test tells them to, and write down what they were asked. */
export class FakeChecks implements RemoteChecks {
  /** The commits that were judged, in order. */
  readonly judged: CommitId[] = [];
  /** What the checks say of each commit they were not told the checks of. They pass unless a test says otherwise. */
  onChecks: (commit: CommitId) => GateOutcome = () => ({ kind: "passed" });
  private readonly runs = new Map<CommitId, readonly RanCheck[]>();

  /** The remote ran these checks on a commit, none at all when the list is empty. */
  ran(commit: CommitId, checks: readonly RanCheck[]): void {
    this.runs.set(commit, checks);
  }

  async judge(_project: ProjectConfig, commit: CommitId): Promise<GateOutcome> {
    this.judged.push(commit);
    const checks = this.runs.get(commit);
    return checks === undefined ? this.onChecks(commit) : outcomeOf(commit, checks);
  }
}
