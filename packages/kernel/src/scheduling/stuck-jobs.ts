export const IDLE_LOOKS_IN_A_ROW_TELLING_STUCK = 3;

export type LookAtJobsAsked =
  | { readonly kind: "seen"; readonly waiting: readonly string[]; readonly running: number }
  | { readonly kind: "forge_could_not_say" };

export type IdleLooksOfWaitingJobs = ReadonlyMap<string, number>;

export type JobsAfterLook = {
  readonly known: IdleLooksOfWaitingJobs;
  readonly stuck: readonly string[];
};

function findJobsWaitingWhileNoneRuns(look: LookAtJobsAsked): readonly string[] {
  return look.kind === "seen" && look.running === 0 ? look.waiting : [];
}

export function tellStuckJobsAfterLook(
  knownBefore: IdleLooksOfWaitingJobs,
  look: LookAtJobsAsked,
): JobsAfterLook {
  const known = new Map(
    findJobsWaitingWhileNoneRuns(look).map((job) => [job, (knownBefore.get(job) ?? 0) + 1]),
  );
  const stuck = [...known]
    .filter(([, idleLooks]) => idleLooks >= IDLE_LOOKS_IN_A_ROW_TELLING_STUCK)
    .map(([job]) => job);
  return { known, stuck };
}
