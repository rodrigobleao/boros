import type { Clashing, CommitId, IntegrationOutcome, StreamId } from "@boros/kernel";
import type { ProjectConfig } from "../project/project.ts";
import type { ReaderOfTrunk } from "./reader-of-trunk.ts";

export type RebasedStream = Extract<IntegrationOutcome, { readonly kind: "rebased" }>;
export type ClashWithTrunk = Extract<IntegrationOutcome, { readonly kind: "conflict" }>;

export type PutOnTrunkOutcome =
  | { readonly kind: "on_top" }
  | RebasedStream
  | ClashWithTrunk
  | { readonly kind: "in_trunk"; readonly commit: CommitId };

export type PlaceForStream =
  { readonly kind: "trunk" } | { readonly kind: "commit"; readonly commit: CommitId };

export type RoundOwed = { readonly kind: "round_owed" };

export type ClashJoined = { readonly kind: "joined" };

export type WorkJoinedOnTrunk = {
  readonly head: CommitId;
  readonly from: CommitId;
  readonly onto: CommitId;
  readonly files: Clashing;
};

export type WishToJoinClash<Joined extends ClashJoined> = {
  readonly answer: Joined;
  readonly maxCharsOfPlaces: number;
};

export type AnswerOfJoining<Joined extends ClashJoined> = Joined & WorkJoinedOnTrunk;

export type EntryOfBatchOutcome =
  Extract<PutOnTrunkOutcome, { readonly kind: "in_trunk" }> | { readonly kind: "left_behind" } | RoundOwed;

export type OrderToIntegrate<Owed extends RoundOwed, Joined extends ClashJoined> = readonly [
  project: ProjectConfig,
  stream: StreamId,
  verified: CommitId,
  answerUnlessFilesPassedRemoteChecks?: Owed,
  wishToJoinClash?: WishToJoinClash<Joined>,
];

export type AnswerToIntegrate<Owed extends RoundOwed, Joined extends ClashJoined> = Promise<
  IntegrationOutcome | NoInfer<Owed> | AnswerOfJoining<NoInfer<Joined>>
>;

export type IntegrateStream = <Owed extends RoundOwed = never, Joined extends ClashJoined = never>(
  ...order: OrderToIntegrate<Owed, Joined>
) => AnswerToIntegrate<Owed, Joined>;

export interface WayOntoTrunk extends ReaderOfTrunk {
  putOnTopOfTrunk<Joined extends ClashJoined = never>(
    project: ProjectConfig,
    stream: StreamId,
    verified: CommitId,
    wishToJoinClash?: WishToJoinClash<Joined>,
  ): Promise<PutOnTrunkOutcome | AnswerOfJoining<NoInfer<Joined>>>;
  putOwnCommitsOnTopOf(
    project: ProjectConfig,
    stream: StreamId,
    verified: CommitId,
    place: PlaceForStream,
  ): Promise<PutOnTrunkOutcome>;
  takeBackToOwnCommits(project: ProjectConfig, stream: StreamId): Promise<CommitId>;
  moveTrunkToLastOfBatch(
    project: ProjectConfig,
    last: StreamId,
    verified: CommitId,
  ): Promise<EntryOfBatchOutcome>;
}
