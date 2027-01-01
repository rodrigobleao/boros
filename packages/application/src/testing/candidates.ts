import type { CommitId, EffectId, StreamId } from "@boros/kernel";
import type { Candidate } from "../gates/candidate.ts";
import type { MemoryOwnChanges } from "./memory-own-changes.ts";

/**
 * The candidates of a world in memory: the ones that its rounds of gates took, and where each one
 * went. A test reads here that a round judged one candidate, and which.
 */
export class FakeCandidates {
  /** Every candidate that was taken, in order, with the round that asked for it. */
  readonly taken: (Candidate & { readonly round: EffectId })[] = [];
  /** The candidate that each copy for a container was made of, and the one that each offer took to the remote. */
  readonly exported: CommitId[] = [];
  readonly offered: CommitId[] = [];
  private readonly log: string[];
  private readonly opened: string[];
  private readonly ownChanges: MemoryOwnChanges;

  /** `log` and `opened` are the ones of the world: what is done here is written down there as well. */
  constructor(log: string[], opened: string[], ownChanges: MemoryOwnChanges) {
    this.log = log;
    this.opened = opened;
    this.ownChanges = ownChanges;
  }

  /**
   * Writes down the candidate that a round took, and answers it with its patch. One that was taken
   * before is answered as it was then. The patch is named after how many runs worked on the stream
   * so far, to show when the candidate was taken.
   */
  taking(stream: StreamId, round: EffectId, commit: CommitId): Candidate {
    const kept = this.taken.find((each) => each.commit === commit);
    if (kept) return this.ownChanges.writePatch(stream, kept);
    const runs = this.log.filter((line) => line.startsWith(`run ${stream} `)).length;
    const taken = { round, commit, patch: `memory://${stream}/patch-after-${runs}-runs` };
    this.taken.push(taken);
    return this.ownChanges.writePatch(stream, taken);
  }

  copied(stream: StreamId, candidate: CommitId): void {
    this.opened.push(`export ${stream}`);
    this.exported.push(candidate);
  }

  offering(stream: StreamId, candidate: CommitId): void {
    this.log.push(`offer ${stream}`);
    this.offered.push(candidate);
  }
}
