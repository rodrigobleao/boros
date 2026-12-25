import type { CommitId, EffectId, StreamId } from "@boros/kernel";
import type { Candidate } from "../candidate.ts";

/**
 * The candidates of a world in memory: the ones that its rounds of gates took, and where each one
 * went. A test reads here that a round judged one candidate, and which.
 */
export class FakeCandidates {
  /** Every candidate that was taken, in order, with the round that asked for it. */
  readonly taken: (Candidate & { readonly round: EffectId })[] = [];
  /** The candidate that each copy for a container was made of, and the commit that each offer took to the remote. */
  readonly exported: CommitId[] = [];
  readonly offered: CommitId[] = [];
  private readonly putOnTrunk = new Map<CommitId, CommitId>();
  private readonly log: string[];
  private readonly opened: string[];

  /** `log` and `opened` are the ones of the world: what is done here is written down there as well. */
  constructor(log: string[], opened: string[]) {
    this.log = log;
    this.opened = opened;
  }

  /**
   * Writes down the candidate that a round took, and answers it with its patch. One that was taken
   * before is answered as it was then. The patch is named after how many runs worked on the stream
   * so far, to show when the candidate was taken.
   */
  taking(stream: StreamId, round: EffectId, commit: CommitId): Candidate {
    const kept = this.taken.find((each) => each.commit === commit);
    if (kept) return kept;
    const runs = this.log.filter((line) => line.startsWith(`run ${stream} `)).length;
    const taken = { round, commit, patch: `memory://${stream}/patch-after-${runs}-runs` };
    this.taken.push(taken);
    return taken;
  }

  copied(stream: StreamId, candidate: CommitId): void {
    this.opened.push(`export ${stream}`);
    this.exported.push(candidate);
  }

  puttingOnTrunk(candidate: CommitId, made: CommitId): CommitId {
    this.putOnTrunk.set(candidate, made);
    return made;
  }

  commitOnTrunkOf(candidate: CommitId): CommitId {
    const made = this.putOnTrunk.get(candidate);
    if (made === undefined) throw new Error(`The candidate ${candidate} was never put on the trunk.`);
    return made;
  }

  offering(stream: StreamId, commit: CommitId): void {
    this.log.push(`offer ${stream}`);
    this.offered.push(commit);
  }
}
