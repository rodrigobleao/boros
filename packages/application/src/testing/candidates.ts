import { type CommitId, CommitIdSchema, type EffectId, type StreamId } from "@boros/kernel";
import type { Candidate } from "../candidate.ts";

/** The candidates are numbered from here, far from the commits of the steps, so that none is taken for one. */
const FIRST_CANDIDATE = 0xc0_00;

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

  /** `log` and `opened` are the ones of the world: what is done here is written down there as well. */
  constructor(log: string[], opened: string[]) {
    this.log = log;
    this.opened = opened;
  }

  /**
   * Like the real adapter, a round that asks again gets the candidate it got before. The patch is
   * named after how many runs worked on the stream so far, to show when the candidate was taken.
   */
  take(stream: StreamId, round: EffectId): Candidate {
    const kept = this.taken.find((each) => each.round === round);
    if (kept) return kept;
    const runs = this.log.filter((line) => line.startsWith(`run ${stream} `)).length;
    const commit = CommitIdSchema.parse((FIRST_CANDIDATE + this.taken.length).toString(16).padStart(40, "0"));
    const taken = { round, commit, patch: `memory://${stream}/patch-after-${runs}-runs` };
    this.taken.push(taken);
    return taken;
  }

  copy(stream: StreamId, candidate: CommitId): string {
    this.opened.push(`export ${stream}`);
    this.exported.push(candidate);
    return `memory://${stream}/tree`;
  }

  offer(stream: StreamId, candidate: CommitId): void {
    this.log.push(`offer ${stream}`);
    this.offered.push(candidate);
  }
}
