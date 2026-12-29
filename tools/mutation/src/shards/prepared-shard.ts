import type { CommitId } from "@boros/kernel";
import { type JoinedPreparation, joinPreparationParts } from "../preparation/joined-preparation.ts";
import type { RefusedPreparation } from "../preparation/preparation-file.ts";
import type { Preparation, Target } from "../runs/outcome.ts";
import { wrongsOf } from "../runs/wrong.ts";
import { commitOfProjectFolder } from "../shared/since.ts";
import {
  type ChangeOfProject,
  findLargeChangeToPrepare,
  type LargeChange,
  LEAST_SIZE_TO_PREPARE_IN_PARTS,
  type SizeOfChange,
} from "./large-change.ts";
import { dealWrongChangesToShards } from "./shard-by-time.ts";
import type { PreparedShard } from "./work-asked.ts";

export const WORDS_BEFORE_NAME_OF_SPLIT = "Split of the wrong changes: ";

export const NAME_OF_SPLIT_BY_HASH = "hash";

export type DealtByTime = {
  readonly name: string;
  readonly targets: readonly Target[];
  readonly preparation: Preparation;
};

function readCommitOfProject(
  root: string,
): { readonly kind: "read"; readonly commit: CommitId } | RefusedPreparation {
  try {
    return { kind: "read", commit: commitOfProjectFolder(root) };
  } catch {
    const reason = `Git names no commit that the project in ${root} is at, and parts are used only at the commit they were made at.`;
    return { kind: "refused", reason };
  }
}

function joinPartsOfProjectCommit(
  root: string,
  large: LargeChange,
  { shard, folder }: PreparedShard,
): JoinedPreparation {
  const read = readCommitOfProject(root);
  if (read.kind !== "read") return read;
  return joinPreparationParts(folder, { ...large, commit: read.commit }, shard.count);
}

function dealWithJoinedParts(
  change: ChangeOfProject,
  prepared: PreparedShard,
  say: (line: string) => void,
  least: SizeOfChange,
): DealtByTime | undefined {
  const large = findLargeChangeToPrepare(change, least);
  if (large === undefined) return undefined;
  const joined = joinPartsOfProjectCommit(change.root, large, prepared);
  if (joined.kind === "refused") {
    say(`The prepared parts are not used, and this shard prepares by itself. ${joined.reason}`);
    return undefined;
  }
  const { name, preparation } = joined;
  const { shard } = prepared;
  const wrongs = wrongsOf(change.root, large.targets);
  const targets = dealWrongChangesToShards(wrongs, preparation, shard.count)
    .filter((_, place) => place === shard.index - 1)
    .flatMap((dealt) => dealt.targets);
  return { name, targets, preparation };
}

export function dealToPreparedShard(
  change: ChangeOfProject,
  prepared: PreparedShard,
  say: (line: string) => void,
  least: SizeOfChange = LEAST_SIZE_TO_PREPARE_IN_PARTS,
): DealtByTime | undefined {
  const dealt = dealWithJoinedParts(change, prepared, say, least);
  say(`${WORDS_BEFORE_NAME_OF_SPLIT}${dealt?.name ?? NAME_OF_SPLIT_BY_HASH}`);
  return dealt;
}
