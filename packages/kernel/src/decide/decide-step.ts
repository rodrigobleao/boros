import { copyPartOfBorosWhenNamed, partNamedByReportOrBefore } from "../plan/part-of-boros.ts";
import { type GatePurpose, MAX_SUMMARY_CHARS } from "../plan/plan.ts";
import type { RunUsage, TimeWentTo } from "../plan/run.ts";
import type { Policy } from "../policy/policy.ts";
import type { Held } from "../policy/request.ts";
import { takeNextRung } from "../retry/ladder.ts";
import { accept } from "../shared/result.ts";
import type {
  GateOutcome,
  GateRefusal,
  GateThatCouldNotRun,
  SetupThatCouldNotRun,
  ToldOfRemoteChecks,
} from "../state/commands.ts";
import {
  type CommandOf,
  type Decision,
  holdOfPostponedRoute,
  reject,
  type StateIn,
} from "../state/decision.ts";
import type { StreamEvent } from "../state/events.ts";
import { findChecksAwaitedBy } from "../state/evolution.ts";
import { putOffOrParkInvalidRequest } from "../state/invalid-request.ts";
import { isRoundOwed, type Progress } from "../state/progress.ts";
import {
  findPassThatSettlesRefusal,
  findStandingCause,
  type JudgedByGates,
  nameOutsideCause,
  readOutsideCause,
} from "../state/refused-round.ts";
import type { StreamState } from "../state/state.ts";
import { recordHowOpenMendWent } from "./decide-mend.ts";

/**
 * The rules of a step: its runs, its gates and its commit. What a step that failed gets next is
 * said by the ladder.
 */

export function hadNoTurn(usage: RunUsage): boolean {
  return usage.turns === 0 && usage.notKnown !== true;
}

function whereMostTimeOfRunWent({ commandsMs, durationMs }: RunUsage): TimeWentTo {
  if (commandsMs === undefined) return "not_known";
  return commandsMs > durationMs / 2 ? "commands" : "model";
}

function parkedAfterRunWithoutTurn(progress: Progress, policy: Policy, why: string): StreamEvent[] {
  const inARow = progress.runsWithoutTurnInARow + 1;
  if (inARow < policy.maxRunsWithoutTurn) return [];
  const detail = `Runs in a row that ended before the agent had a turn: ${inARow}. The last one said: ${why}`;
  return [{ type: "StreamParked", reason: "runs_without_turn", detail: detail.slice(0, MAX_SUMMARY_CHARS) }];
}

function parkedAsCouldNotRun(whatCouldNotRun: string, detail: string): StreamEvent {
  const why = `${whatCouldNotRun} could not run: ${detail}`;
  return { type: "StreamParked", reason: "could_not_run", detail: why.slice(0, MAX_SUMMARY_CHARS) };
}

function parkWhenSetupCouldNotRun(
  { step, attempt }: Progress,
  { gate, detail }: SetupThatCouldNotRun,
): StreamEvent[] {
  return [
    { type: "SetupCouldNotRun", step, attempt, gate, detail },
    parkedAsCouldNotRun(`The setup command ${gate}`, detail),
  ];
}

export function onRunReport(state: StreamState, command: CommandOf<"ReportRun">, policy: Held): Decision {
  if (state.status !== "running") return reject(state, "stale_report");
  const { step, attempt } = state;
  const { outcome, usage } = command;
  const ran = {
    step,
    attempt,
    usage,
    ...(command.session === undefined ? {} : { session: command.session }),
    ...(command.base === undefined ? {} : { base: command.base }),
  };
  switch (outcome.kind) {
    case "succeeded":
      return accept([
        { type: "RunSucceeded", ...ran, summary: outcome.summary, ...copyPartOfBorosWhenNamed(outcome) },
      ]);
    case "failed":
    case "past_limit": {
      if (hadNoTurn(usage)) {
        return accept([
          { type: "RunWithoutTurn", ...ran, why: outcome.why, ...copyPartOfBorosWhenNamed(outcome) },
          ...parkedAfterRunWithoutTurn(state, policy, outcome.why),
        ]);
      }
      if (outcome.kind === "past_limit") {
        const passed = { why: outcome.why, timeWentTo: whereMostTimeOfRunWent(usage) };
        return accept([
          { type: "RunPastLimit", ...ran, ...passed },
          ...takeNextRung(state, policy, { kind: "past_limit", ...passed }),
        ]);
      }
      const partOfBoros = partNamedByReportOrBefore([outcome], state.partOfBoros);
      return accept([
        { type: "RunFailed", ...ran, why: outcome.why, ...copyPartOfBorosWhenNamed(outcome) },
        ...takeNextRung({ ...state, partOfBoros }, policy, { kind: "run_failed", why: outcome.why }),
      ]);
    }
    case "out_of_reach":
      return accept([
        { type: "RunOutOfReach", ...ran, why: outcome.why },
        ...takeNextRung(state, policy, { kind: "out_of_reach", why: outcome.why }),
      ]);
    case "postponed":
      return accept([{ type: "RunPostponed", ...ran, ...holdOfPostponedRoute(state.route, outcome) }]);
    case "invalid_request":
      return accept(putOffOrParkInvalidRequest(state, outcome.why, ran));
    case "setup_could_not_run":
      return accept(parkWhenSetupCouldNotRun(state, outcome));
    case "blocked_outside":
      return accept([
        { type: "RunBlockedOutside", ...ran, why: outcome.why },
        {
          type: "StreamParked",
          reason: "blocked_outside",
          detail: outcome.why,
          outsideCause: readOutsideCause(state),
        },
      ]);
  }
}

/**
 * Gates that refuse the work are asked again on the same work, as many times as the policy says,
 * before the refusal counts. A check that fails now and then is not the work being wrong, and it
 * should cost the stream neither an attempt nor its place in the trunk. A gate that is certain of
 * its answer is not asked again: it would say the same, and take as long to say it.
 */
export function askedAgain(
  state: StateIn<"verifying" | "checking" | "reverifying" | "proving">,
  purpose: GatePurpose,
  refusal: GateRefusal,
  policy: Policy,
): StreamEvent[] {
  if (refusal.certain === true) return [];
  if (state.doubts.length >= policy.gates.rerunsOnFailure) return [];
  const { gate, detail } = refusal;
  const conditions = { ...copyTrunkUnderWhenNamed(refusal), ...copyTimesWhenTold(refusal) };
  return [{ type: "GatesAskedAgain", purpose, gate, detail, ...conditions }];
}

export function parkWhenOutsideCauseStands(judged: JudgedByGates, { gate }: GateRefusal): StreamEvent[] {
  const refusedBy = findPassThatSettlesRefusal(judged);
  const standing = findStandingCause(judged.outsideTries, { gate, refusedBy });
  if (standing === undefined) return [];
  const outsideCause = nameOutsideCause(gate, refusedBy);
  return [{ type: "StreamParked", reason: "blocked_outside", detail: standing.why, outsideCause }];
}

export function copyTrunkUnderWhenNamed({ trunkUnder }: Pick<GateRefusal, "trunkUnder">) {
  return trunkUnder === undefined ? {} : { trunkUnder };
}

export function copyUnnoticedChangesWhenTold({ unnoticedChanges }: Pick<GateRefusal, "unnoticedChanges">) {
  return unnoticedChanges === undefined ? {} : { unnoticedChanges };
}

export function copyTimesWhenTold({ times }: Pick<GateRefusal, "times">) {
  return times === undefined ? {} : { times };
}

export function gatesPassedAsReported(
  purpose: GatePurpose,
  { commit, gates, remote, trunkUnder, times }: Extract<GateOutcome, { readonly kind: "passed" }>,
): StreamEvent {
  return {
    type: "GatesPassed",
    purpose,
    ...(commit === undefined ? {} : { commit }),
    ...(gates === undefined ? {} : { gates }),
    ...(remote === undefined ? {} : { remote }),
    ...copyTrunkUnderWhenNamed({ trunkUnder }),
    ...copyTimesWhenTold({ times }),
  };
}

export function parkWhenGateCouldNotRun(
  purpose: GatePurpose,
  { gate, detail, times }: GateThatCouldNotRun,
): StreamEvent[] {
  return [
    { type: "GatesCouldNotRun", purpose, gate, detail, ...copyTimesWhenTold({ times }) },
    parkedAsCouldNotRun(`The gate ${gate}`, detail),
  ];
}

export function onStepGates(state: StreamState, command: CommandOf<"ReportGates">, policy: Held): Decision {
  if (state.status !== "verifying") return reject(state, "stale_report");
  if (command.outcome.kind === "passed") {
    const { mendWent } = command.outcome;
    return accept([
      ...recordHowOpenMendWent(state, mendWent),
      gatesPassedAsReported("step", command.outcome),
    ]);
  }
  if (command.outcome.kind === "could_not_run") {
    return accept(parkWhenGateCouldNotRun("step", command.outcome));
  }
  const { gate, detail } = command.outcome;
  const failed: StreamEvent = {
    type: "GatesFailed",
    purpose: "step",
    gate,
    detail,
    ...copyTrunkUnderWhenNamed(command.outcome),
    ...copyTimesWhenTold(command.outcome),
    ...copyUnnoticedChangesWhenTold(command.outcome),
  };
  const parkedOutside = parkWhenOutsideCauseStands(state, command.outcome);
  if (parkedOutside.length > 0) return accept([failed, ...parkedOutside]);
  const again = askedAgain(state, "step", command.outcome, policy);
  if (again.length > 0) return accept(again);
  return accept([failed, ...takeNextRung(state, policy, { kind: "gate_failed", gate, detail })]);
}

/**
 * The gates of this machine passed, of a step or of a stream that was rebased, and the checks at
 * the remote are next. A stream that waits for those was told so already.
 */
export function onLocalGatesPassed(
  state: StreamState,
  { entryGatesNext, mendWent, times }: CommandOf<"ReportLocalGatesPassed">,
): Decision {
  const isJudged = state.status === "verifying" || state.status === "reverifying";
  if (!isJudged || state.awaits === "checks") return reject(state, "stale_report");
  const went = recordHowOpenMendWent(state, mendWent);
  const measured = copyTimesWhenTold({ times });
  if (state.status === "verifying")
    return accept([...went, { type: "ChecksAwaited", purpose: "step", ...measured }]);
  const awaited: StreamEvent = { type: "ChecksAwaited", purpose: "integration", ...measured };
  const areBothNext = entryGatesNext && !isRoundOwed(state);
  return accept([...went, awaited, ...(areBothNext ? [{ type: "EntryGatesAwaited" } as const] : [])]);
}

function eventOfToldRemoteChecks({ ask: _ask, ...told }: ToldOfRemoteChecks): StreamEvent {
  switch (told.type) {
    case "RecordChecksSent":
      return { ...told, type: "ChecksSent" };
    case "RecordChecksToldStuck":
      return { ...told, type: "ChecksToldStuck" };
    case "RecordStuckChecksWentOn":
      return { ...told, type: "StuckChecksWentOn" };
  }
}

export function onToldOfRemoteChecks(state: StreamState, command: ToldOfRemoteChecks): Decision {
  const awaited = findChecksAwaitedBy(state);
  const isAwaited = awaited?.ask === command.ask && awaited.purpose === command.purpose;
  return isAwaited ? accept([eventOfToldRemoteChecks(command)]) : reject(state, "stale_report");
}

export function onSealReport(state: StreamState, command: CommandOf<"ReportSeal">): Decision {
  if (state.status !== "sealing") return reject(state, "stale_report");
  const isLastStep = state.step === state.plan.length - 1;
  const { outside, checksNext } = command;
  const sealed: StreamEvent = {
    type: "StepSealed",
    step: state.step,
    commit: command.commit,
    ...(outside === undefined ? {} : { outside }),
  };
  const areChecksNext = isLastStep && checksNext && state.owedRound !== "put_off_at_next_seal";
  return accept(areChecksNext ? [sealed, { type: "ChecksAwaited", purpose: "change" }] : [sealed]);
}
