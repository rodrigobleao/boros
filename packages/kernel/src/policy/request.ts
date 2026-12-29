import type { StreamNames } from "../plan/names-of-parts.ts";
import type { CommitId } from "../plan/plan.ts";
import type { Tier } from "../plan/risk.ts";
import type { MergedStream, PolicyAndMergedStreams } from "./forecast.ts";
import { policyOfOwnWork } from "./own-work.ts";
import type { Policy } from "./policy.ts";
import type { PolicyHash } from "./policy-hash.ts";

/** How a stream was opened, as far as what it is held to goes. */
export type Opening = {
  /** Whether boros opened the stream for itself. */
  readonly own: boolean;
  /** Up to which tier the request lets its change into the trunk by itself, when it says so. */
  readonly autonomy: Tier | undefined;
};

export type StartConditions = { readonly policyHash?: PolicyHash; readonly borosCommit?: CommitId };

/**
 * What one stream is held to: a policy and, when boros opened the stream for itself, the mark of
 * that. Nobody asked for such work, so what is said of it never sends anyone to ask for it again.
 */
export type Held = PolicyAndMergedStreams & {
  readonly own?: true;
  readonly startConditions?: StartConditions;
  readonly streamNames?: StreamNames;
};

/**
 * The policy that one stream is held to, made from the policy of the owner and from how the stream
 * was opened. What may enter the trunk by itself is said before the work, never during it:
 * - A request that names a tier is held to that one, lower or higher than the tier of the policy:
 *   it is what the owner says of that one task.
 * - A request that names none is held to the policy as it is.
 * - Work that boros asked of itself is held to the policy of such work, whatever it names: boros
 *   never says how far its own change may go.
 */
export function policyOfStream(
  policy: Policy,
  opening: Opening,
  startConditions?: StartConditions,
  mergedStreams?: readonly MergedStream[],
  streamNames?: StreamNames,
): Held {
  const passedOn = {
    ...(startConditions === undefined ? {} : { startConditions }),
    ...(mergedStreams === undefined ? {} : { mergedStreams }),
    ...(streamNames === undefined ? {} : { streamNames }),
  };
  if (opening.own) return { ...policyOfOwnWork(policy), own: true, ...passedOn };
  const risk = { ...policy.risk, autonomy: opening.autonomy ?? policy.risk.autonomy };
  return { ...policy, risk, ...passedOn };
}
