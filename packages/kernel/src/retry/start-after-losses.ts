import type { EndingOfLostStart } from "../state/processes-ended.ts";

export const LOSSES_IN_ROW_BEFORE_CLEAN_START = 3;

export type LossesOfStep = {
  readonly ofEarlierRuns: readonly EndingOfLostStart[];
  readonly ofThisRun: readonly EndingOfLostStart[];
};

export type StartOfRun =
  | { readonly kind: "as_asked" }
  | { readonly kind: "goes_on"; readonly hasStartedClean: boolean }
  | { readonly kind: "starts_clean" };

function isLossThatCounts({ kind }: EndingOfLostStart): boolean {
  return kind !== "ended_by_boros";
}

export function decideStartAfterLosses(
  { ofEarlierRuns, ofThisRun }: LossesOfStep,
  isAskedToGoOn: boolean,
): StartOfRun {
  const inRow = [...ofEarlierRuns, ...ofThisRun];
  const last = inRow.at(-1);
  if (last === undefined) return { kind: "as_asked" };
  const counted = inRow.filter(isLossThatCounts).length;
  if (isLossThatCounts(last) && counted % LOSSES_IN_ROW_BEFORE_CLEAN_START === 0)
    return { kind: "starts_clean" };
  if (ofThisRun.length === 0 && !isAskedToGoOn) return { kind: "as_asked" };
  return { kind: "goes_on", hasStartedClean: counted >= LOSSES_IN_ROW_BEFORE_CLEAN_START };
}
