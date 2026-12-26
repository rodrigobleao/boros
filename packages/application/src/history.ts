import {
  ABSENT,
  addUsage,
  type CommandId,
  evolve,
  type Finding,
  type GateFailure,
  isParkedAsAfterEnded,
  isTrunkRead,
  NO_USAGE,
  type Opening,
  type ParkReason,
  type Route,
  type RunUsage,
  revisitsSinceProgress,
  type Stopped,
  type StreamState,
  type Tier,
} from "@boros/kernel";
import type { Origin, StoredEvent } from "./ports.ts";

/** The state of a stream is its events applied in order. */
export function stateOf(history: readonly StoredEvent[]): StreamState {
  return history.reduce((state, event) => evolve(state, event.body), ABSENT);
}

/** Where a stream belongs: the organization and the project of its first event. */
export function originOf(history: readonly StoredEvent[]): Origin | undefined {
  const first = history[0];
  return first ? { organization: first.meta.organization, project: first.meta.project } : undefined;
}

/**
 * The event that opened a stream, when boros opened the stream for itself: the system is behind
 * that event. Whoever asks at an entry point is a person or a service, so nothing else opens a
 * stream that way. Nothing for a stream that someone asked for.
 */
export function ownOpening(history: readonly StoredEvent[]): StoredEvent | undefined {
  const first = history[0];
  return first?.meta.actor.kind === "system" ? first : undefined;
}

/**
 * What a request that boros made for itself rests on, as the event that opened its stream says it.
 * Only the event of a request that brought no steps says so, and any other is read as saying nothing.
 */
export function restingOn(opened: StoredEvent): readonly string[] {
  // The evidence of a diagnosis is another thing, so the event is asked what it is first.
  return opened.body.type === "StreamOpened" ? (opened.body.evidence ?? []) : [];
}

/**
 * Up to which tier the request of a stream lets its change into the trunk by itself, as the event
 * that opened the stream says it. Nothing when the request named none: the policy says it then.
 */
export function autonomyNamed(history: readonly StoredEvent[]): Tier | undefined {
  const said: { readonly type: string; readonly autonomy?: Tier | undefined } | undefined = history[0]?.body;
  return said?.autonomy;
}

/** How a stream was opened, as far as what it is held to goes: its first event says all of it. */
export function openedAs(history: readonly StoredEvent[]): Opening {
  return { own: ownOpening(history) !== undefined, autonomy: autonomyNamed(history) };
}

/**
 * The command that opened a stream: the one that caused its first event. Whoever asked for the work
 * under an id of their own finds the stream again by it.
 */
export function openingOf(history: readonly StoredEvent[]): CommandId | undefined {
  return history[0]?.meta.causedBy;
}

/** What the work of a stream consumed: its planning, its runs and its reviews, also the ones that failed. */
export function usageOf(history: readonly StoredEvent[]): RunUsage {
  return history.reduce(
    (total, { body }) => ("usage" in body && body.usage ? addUsage(total, body.usage) : total),
    NO_USAGE,
  );
}

/**
 * How many sessions of an agent the stream had that are over: plannings, runs and reviews. It is
 * the number that the charter counts for each change that reaches the trunk.
 */
export function sessionsOf(history: readonly StoredEvent[]): number {
  return history.filter(({ body }) => "usage" in body && body.usage !== undefined).length;
}

/**
 * Whether the work that follows an event is on the route that its role names to use while its own
 * is held. The event that starts a planning or a run says so itself. A diagnosis, a new plan and a
 * review start on their own route, and go to the other one, or come back from it, when the event
 * of an ask put off says where the next ask goes. Any other event leaves the work where it was.
 */
function inPlaceAfter(body: StoredEvent["body"], before: boolean): boolean {
  switch (body.type) {
    case "PlanningStarted":
    case "RunStarted":
      return body.standsInFor !== undefined;
    case "DiagnosisStarted":
    case "ReplanningStarted":
    case "ChangeAssessed":
      return false;
    case "DiagnosisPostponed":
    case "ReplanningPostponed":
    case "ReviewPostponed":
      return body.movesTo === undefined ? before : body.movesTo.standsInFor !== undefined;
    case "StreamOpened":
    case "PlanningFailed":
    case "PlanningPostponed":
    case "StreamPlanned":
    case "RunSucceeded":
    case "RunFailed":
    case "RunWithoutTurn":
    case "RunPostponed":
    case "ChecksAwaited":
    case "GatesPassed":
    case "GatesFailed":
    case "GatesAskedAgain":
    case "StepRetryGranted":
    case "StepSealed":
    case "StepDiagnosed":
    case "DiagnosisFailed":
    case "StreamReplanned":
    case "ReplanningFailed":
    case "ReviewPassed":
    case "ReviewRejected":
    case "ReviewFailed":
    case "StreamRebased":
    case "StreamMerged":
    case "ChangeRecorded":
    case "TrunkAskedAgain":
    case "TrunkPassed":
    case "TrunkFailed":
    case "TrunkUnread":
    case "StreamStopping":
    case "WorkStopped":
    case "StreamParked":
    case "StreamResumed":
    case "StreamAuthorized":
    case "AuthorizationHeld":
    case "AfterReplaced":
      return before;
  }
}

/**
 * How many of the sessions of a stream that are over ran on the route that their role names to use
 * while its own is held: plannings, runs, diagnoses and reviews, however they ended. None in a
 * stream whose policy names no such route.
 */
export function sessionsInPlace(history: readonly StoredEvent[]): number {
  let inPlace = false;
  let sessions = 0;
  for (const { body } of history) {
    if (inPlace && "usage" in body && body.usage !== undefined) sessions += 1;
    inPlace = inPlaceAfter(body, inPlace);
  }
  return sessions;
}

/** Who carries out a run, as a commit says it: the runtime and its model. */
function nameOf({ runtime, model }: Route): string {
  return model === undefined ? runtime : `${runtime}/${model}`;
}

/**
 * Who carries out a run, as the event that started it says: the runtime and its model, and the
 * route that this one stood in for when the run went to the route used while its own was held.
 */
function ranBy({ route, standsInFor }: Extract<StoredEvent["body"], { type: "RunStarted" }>): string {
  const by = nameOf(route);
  return standsInFor === undefined ? by : `${by}, in place of ${nameOf(standsInFor)}, which was held`;
}

/**
 * Who carried out the last run of a step, as the commit of the step will say: the runtime and its
 * model, and the route it stood in for when it did.
 */
export function madeBy(history: readonly StoredEvent[], step: number): string | undefined {
  const started = history.findLast((event) => event.body.type === "RunStarted" && event.body.step === step);
  if (started?.body.type !== "RunStarted") return undefined;
  return ranBy(started.body);
}

/**
 * An attempt at a step that was not enough: which one, who made it, and what stopped it. Either its
 * run gave up and said why, or a gate refused its work and printed why.
 */
export type FailedAttempt = {
  readonly attempt: number;
  readonly by: string;
  readonly stopped:
    | { readonly kind: "run_failed"; readonly why: string }
    | ({ readonly kind: "gate_failed" } & GateFailure);
};

/**
 * The attempts at a step that failed, in order, since the stream was last planned: a run that gave
 * up, or work that the gates refused. A new plan of what is left starts the list over, because the
 * step at that place is another one from then on.
 */
export function failedAttempts(history: readonly StoredEvent[], step: number): FailedAttempt[] {
  let failed: FailedAttempt[] = [];
  let run: Pick<FailedAttempt, "attempt" | "by"> | undefined;
  for (const { body } of history) {
    if (body.type === "StreamReplanned") failed = [];
    if (body.type === "RunStarted") {
      run = body.step === step ? { attempt: body.attempt, by: ranBy(body) } : undefined;
    }
    if (!run) continue;
    if (body.type === "RunFailed") failed.push({ ...run, stopped: { kind: "run_failed", why: body.why } });
    if (body.type === "GatesFailed") {
      failed.push({ ...run, stopped: { kind: "gate_failed", gate: body.gate, detail: body.detail } });
    }
  }
  return failed;
}

/**
 * What the gates answered to the attempts at a step: each distinct refusal once, in the order they
 * first came. It is what the judges of the step said, and nothing of what an attempt did or wrote,
 * so whoever tries the step next may be told it and still try on its own.
 */
export function refusalsOf(attempts: readonly FailedAttempt[]): GateFailure[] {
  const refusals: GateFailure[] = [];
  for (const { stopped } of attempts) {
    if (stopped.kind !== "gate_failed") continue;
    const { gate, detail } = stopped;
    const known = refusals.some((each) => each.gate === gate && each.detail === detail);
    if (!known) refusals.push({ gate, detail });
  }
  return refusals;
}

const PARKED_FOR_A_FAILURE: ReadonlySet<ParkReason> = new Set(["attempts_exhausted", "broken_after_rebase"]);

const EVENTS_THAT_TRY_NOTHING: ReadonlySet<StoredEvent["body"]["type"]> = new Set([
  "StreamStopping",
  "WorkStopped",
  "StreamParked",
  "StreamResumed",
  "DiagnosisStarted",
  "StepDiagnosed",
  "DiagnosisFailed",
  "DiagnosisPostponed",
  "ReplanningStarted",
  "ReplanningFailed",
  "ReplanningPostponed",
]);

export function gateRefusalBehindPark(history: readonly StoredEvent[]): GateFailure | undefined {
  const park = history.at(-1)?.body;
  if (park?.type !== "StreamParked" || !PARKED_FOR_A_FAILURE.has(park.reason)) return undefined;
  const failure = history.findLast(({ body }) => !EVENTS_THAT_TRY_NOTHING.has(body.type))?.body;
  return failure?.type === "GatesFailed" ? { gate: failure.gate, detail: failure.detail } : undefined;
}

/**
 * Whether the last thing that happened to a stream is that it was taken up again. What it waits for
 * now is then what it waited for when it stopped, asked for once more about the same work.
 */
export function isStreamJustResumed(history: readonly StoredEvent[]): boolean {
  return history.at(-1)?.body.type === "StreamResumed";
}

/**
 * What the last review that sent the change back found, for the review that is asked about it.
 * Nothing when no review did, or when a review approved the change after it: what it found was
 * settled then, and the next review reads the change whole. A review that failed or was put off
 * settles nothing, so it leaves the findings as they were.
 */
export function lastFindings(history: readonly StoredEvent[]): readonly Finding[] {
  const verdict = history.findLast(
    ({ body }) => body.type === "ReviewRejected" || body.type === "ReviewPassed",
  );
  return verdict?.body.type === "ReviewRejected" ? verdict.body.findings : [];
}

export function findingsOwed(history: readonly StoredEvent[]): readonly Finding[] {
  const last = history.findLast(
    ({ body }) => body.type === "ReviewRejected" || body.type === "ChangeAssessed",
  );
  return last?.body.type === "ReviewRejected" ? last.body.findings : [];
}

/**
 * Why the last answer to the review that is asked again could not be used, so that the reviewer
 * does not repeat it. Nothing when a verdict, or a new change to review, came after it: that review
 * starts clean. A review that was put off gave no answer, so it leaves the reason as it was.
 */
export function lastReviewRefusal(history: readonly StoredEvent[]): string | undefined {
  const last = history.findLast(({ body }) =>
    ["ReviewFailed", "ReviewPassed", "ReviewRejected", "ChangeAssessed"].includes(body.type),
  );
  return last?.body.type === "ReviewFailed" ? last.body.why : undefined;
}

/**
 * Whether the change of a stream, as it was last assessed, changes no file: its author says that
 * the trunk already did what was asked. No when the change was never assessed.
 */
export function changedNothing(history: readonly StoredEvent[]): boolean {
  const assessed = history.findLast((event) => event.body.type === "ChangeAssessed");
  return assessed?.body.type === "ChangeAssessed" && assessed.body.files === 0;
}

export function eventsUpToEntryIntoTrunk(history: readonly StoredEvent[]): readonly StoredEvent[] {
  return history.filter(({ body }) => !isTrunkRead(body));
}

/**
 * The refusals of the gates that were asked again and did not repeat: the same work passed in the
 * end. A check that does this does not always give the same answer. The policy allows more than one
 * new round, so every refusal of the unbroken run that ends in a pass counts, not only the last. A
 * run that ends in a refusal that counted is of work that was wrong, and none of it counts.
 */
export function refusalsNotRepeated(history: readonly StoredEvent[]): readonly StoredEvent[] {
  const found: StoredEvent[] = [];
  let doubted: StoredEvent[] = [];
  for (const event of history.filter(({ body }) => body.type.startsWith("Gates"))) {
    if (event.body.type === "GatesAskedAgain") {
      doubted.push(event);
      continue;
    }
    if (event.body.type === "GatesPassed") found.push(...doubted);
    doubted = [];
  }
  return found;
}

function isChangeOfNameInPark(before: StreamState, { body }: StoredEvent): boolean {
  return isParkedAsAfterEnded(before) && body.type === "StreamParked" && body.reason === "after_ended";
}

export function foldChangesOfNameIntoParks(history: readonly StoredEvent[]): readonly StoredEvent[] {
  const folded: StoredEvent[] = [];
  let state: StreamState = ABSENT;
  for (const event of history) {
    const place = isChangeOfNameInPark(state, event)
      ? folded.findLastIndex(({ body }) => body.type === "StreamParked")
      : folded.length;
    folded[place] = { meta: folded[place]?.meta ?? event.meta, body: event.body };
    state = evolve(state, event.body);
  }
  return folded;
}

export function lastEndOf(history: readonly StoredEvent[]): StoredEvent | undefined {
  return foldChangesOfNameIntoParks(history).findLast(
    ({ body }) => body.type === "StreamMerged" || body.type === "StreamParked",
  );
}

export function stoppedOf(history: readonly StoredEvent[]): Stopped | undefined {
  const state = stateOf(history);
  const last = lastEndOf(history);
  // unobservable: types: only the types need it, since a stream that is not stopped has no reason to judge
  if (state.status !== "parked" || !last) return undefined;
  return { reason: state.reason, at: last.meta.occurredAt, revisits: revisitsSinceProgress(history) };
}
