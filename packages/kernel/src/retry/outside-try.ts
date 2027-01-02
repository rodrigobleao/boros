import type { CommitId } from "../plan/plan.ts";
import type { Policy } from "../policy/policy.ts";
import { type Progress, progressWithoutStatusFields } from "../state/progress.ts";
import {
  copyWhatStreamHadThen,
  type OutsideTry,
  type RefusedRound,
  rememberStandingCause,
  type WhyTriedNow,
} from "../state/refused-round.ts";
import type { Parked, Steady, UnheldRound } from "../state/state.ts";
import { resumeParkedStream } from "./resume.ts";

export function nextOutsideTry(
  { at, reason, outsideCause }: Parked,
  because: WhyTriedNow,
  { outsideTries }: Policy,
): OutsideTry | undefined {
  if (reason !== "blocked_outside" || outsideCause === undefined || !("outsideTries" in at)) return undefined;
  const { made } = at.outsideTries;
  if (made >= outsideTries.times) return undefined;
  return { number: made + 1, because, asksAgain: at.refusedRound === undefined ? "run" : "gates" };
}

type StoppedWithRefusedRound = Extract<Steady, Progress> & { readonly refusedRound: RefusedRound };

function isRefusedRoundKept(steady: Steady): steady is StoppedWithRefusedRound {
  const stopped: { readonly status: Steady["status"]; readonly refusedRound?: RefusedRound | undefined } =
    steady;
  return stopped.refusedRound !== undefined;
}

type AskedAnew = Progress & { readonly doubts: readonly [] };

function askBothRoundsAgain(progress: AskedAnew, head: CommitId, unheldBeside: UnheldRound): Steady {
  const unheld = { ...unheldBeside, doubts: progress.doubts };
  return { ...progress, status: "reverifying", head, awaits: "checks", unheld };
}

function askRefusedRoundAgain(stopped: Progress, round: RefusedRound): Steady {
  const progress: AskedAnew = {
    ...progressWithoutStatusFields(stopped),
    ...copyWhatStreamHadThen(round),
    refusedRound: undefined,
    faultOutside: undefined,
    doubts: [],
  };
  switch (round.purpose) {
    case "step":
      return { ...progress, status: "verifying", awaits: round.refusedBy };
    case "change":
      return { ...progress, status: "checking", head: round.head, oncePassed: round.oncePassed };
    case "integration":
      return round.unheldBeside
        ? askBothRoundsAgain(progress, round.head, round.unheldBeside)
        : { ...progress, status: "reverifying", head: round.head, awaits: round.refusedBy };
    case "entry":
      return round.unheldBeside
        ? askBothRoundsAgain(progress, round.head, round.unheldBeside)
        : { ...progress, status: "proving", head: round.head };
  }
}

export function resumeForOutsideTry(parked: Parked, { number, asksAgain }: OutsideTry): Steady | undefined {
  if (asksAgain === "run") {
    const ready = resumeParkedStream(parked);
    if (ready.status !== "ready") return undefined;
    return { ...ready, outsideTries: { ...ready.outsideTries, made: number } };
  }
  const { at, detail: why } = parked;
  if (!isRefusedRoundKept(at)) return undefined;
  const { gate, refusedBy } = at.refusedRound;
  const standing = rememberStandingCause(at.outsideTries.standing, { gate, refusedBy, why });
  return askRefusedRoundAgain({ ...at, outsideTries: { made: number, standing } }, at.refusedRound);
}
