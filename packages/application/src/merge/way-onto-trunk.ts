import type { CommitId, IntegrationOutcome, StreamId } from "@boros/kernel";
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

export type EntryOfBatchOutcome =
  Extract<PutOnTrunkOutcome, { readonly kind: "in_trunk" }> | { readonly kind: "left_behind" } | RoundOwed;

export type OrderToIntegrate<Owed extends RoundOwed> = readonly [
  project: ProjectConfig,
  stream: StreamId,
  verified: CommitId,
  answerUnlessFilesPassedRemoteChecks?: Owed,
];

export type AnswerToIntegrate<Owed extends RoundOwed> = Promise<IntegrationOutcome | NoInfer<Owed>>;

export type IntegrateStream = <Owed extends RoundOwed = never>(
  ...order: OrderToIntegrate<Owed>
) => AnswerToIntegrate<Owed>;

export interface WayOntoTrunk extends ReaderOfTrunk {
  putOnTopOfTrunk(project: ProjectConfig, stream: StreamId, verified: CommitId): Promise<PutOnTrunkOutcome>;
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
