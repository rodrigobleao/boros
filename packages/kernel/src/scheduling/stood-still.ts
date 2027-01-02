import type { EventMeta } from "../envelope/event.ts";
import type { Instant } from "../shared/instant.ts";
import { MS_PER_MINUTE } from "../shared/units.ts";
import type { StreamEvent } from "../state/events.ts";

export const LONGEST_GAP_WITHOUT_STANDING_STILL_MS = MS_PER_MINUTE;

const WHAT_EACH_EVENT_SAYS = {
  StreamOpened: "work",
  PlanningStarted: "wait",
  PlanningFailed: "work",
  PlanningPostponed: "wait",
  StreamPlanned: "work",
  StreamDivided: "work",
  RunStarted: "wait",
  RunSucceeded: "work",
  RunFailed: "work",
  RunWithoutTurn: "work",
  RunOutOfReach: "work",
  RunPastLimit: "work",
  RunBlockedOutside: "work",
  SetupCouldNotRun: "work",
  RunPostponed: "wait",
  StreamGivingPlace: "wait",
  PlaceGiven: "wait",
  PlaceTakenAgain: "wait",
  RequestCalledInvalid: "work",
  ChecksAwaited: "work",
  ChecksSent: "wait",
  ChecksToldStuck: "wait",
  StuckChecksWentOn: "wait",
  GatesPassed: "work",
  GatesFailed: "work",
  GatesAskedAgain: "work",
  GatesCouldNotRun: "work",
  ShortMendOpened: "work",
  MendWent: "work",
  // why: a clash with the trunk is told by this event alone, so the work that met it ended then; held by "did not stand still when a clash with the trunk sends it straight to a run"
  StepRetryGranted: "work",
  StepSealed: "work",
  ProcessesEnded: "wait",
  WorkStartLost: "wait",
  DiagnosisStarted: "wait",
  StepDiagnosed: "work",
  DiagnosisFailed: "work",
  DiagnosisPostponed: "wait",
  ReplanningStarted: "wait",
  StreamReplanned: "work",
  ReplanningFailed: "work",
  ReplanningPostponed: "wait",
  AnalystAsked: "wait",
  AnalystSaidGoOn: "work",
  AnalystSaidReplan: "work",
  AnalystSaidEnd: "work",
  AnalystAskedAtLadderEnd: "wait",
  AnalystSaidGoOnAtLadderEnd: "work",
  AnalystSaidStopAtLadderEnd: "work",
  AnalystFailed: "work",
  AnalystPostponed: "wait",
  ChangeAssessed: "work",
  ReviewPassed: "work",
  ReviewRejected: "work",
  ReviewFailed: "work",
  ReviewPostponed: "wait",
  EntryGatesAwaited: "work",
  OwedRoundAwaited: "work",
  StreamRebased: "work",
  ClashJoined: "work",
  JoinedReviewAsked: "work",
  JoiningUndone: "work",
  StreamMerged: "work",
  ChangeRecorded: "work",
  TrunkAskedAgain: "work",
  TrunkPassed: "work",
  TrunkFailed: "work",
  TrunkUnread: "work",
  StreamStopping: "wait",
  WorkStopped: "work",
  StreamParked: "park",
  StreamResumed: "wait",
  StreamAuthorized: "wait",
  AuthorizationHeld: "wait",
  AfterReplaced: "wait",
  UrgencySaid: "wait",
  UrgencyTakenBack: "wait",
} as const satisfies Record<StreamEvent["type"], "work" | "wait" | "park">;

type HappenedAtInstant = {
  readonly body: Pick<StreamEvent, "type">;
  readonly meta: Pick<EventMeta, "occurredAt">;
};

type LastWork =
  | { readonly kind: "none" }
  | { readonly kind: "done"; readonly at: Instant }
  | { readonly kind: "parked_since" };

function findLastWorkAfterEvent(before: LastWork, { body, meta }: HappenedAtInstant): LastWork {
  switch (WHAT_EACH_EVENT_SAYS[body.type]) {
    case "work":
      return { kind: "done", at: meta.occurredAt };
    case "wait":
      return before;
    case "park":
      return { kind: "parked_since" };
  }
}

export function hasStreamStoodStill(history: readonly HappenedAtInstant[], now: Instant): boolean {
  const lastWork = history.reduce<LastWork>(findLastWorkAfterEvent, { kind: "none" });
  switch (lastWork.kind) {
    case "none":
      return false;
    case "done":
      return now - lastWork.at > LONGEST_GAP_WITHOUT_STANDING_STILL_MS;
    case "parked_since":
      return true;
  }
}
