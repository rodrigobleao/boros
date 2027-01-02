import { EffectIdSchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { WaitGivenUp } from "../agent/closing.ts";
import type { EffectRef } from "../agent/run-contract.ts";
import { listHeldGates, requestGatesOnCandidate, requestSetupOfWorkspace } from "../gates/gate-request.ts";
import {
  type EndingOfRound,
  type GateEvidence,
  type OutcomeOfGateNotPassed,
  RoundCutShort,
} from "../gates/gate-runner.ts";
import { saidBy } from "../log/troubles.ts";
import type { Application, GateRequest, IdSource } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";

const PREFIX_OF_REHEARSAL_NAMES = "rehearsal-";

export type PartOfRehearsal = "setup" | "gates";

export type MissingForRehearsal = "clean start" | "workspace" | "candidate" | "container" | "round";

export type EndingOfRehearsal =
  | { readonly kind: "passed" }
  | { readonly kind: "command_did_not_pass"; readonly part: PartOfRehearsal; readonly evidence: GateEvidence }
  | {
      readonly kind: "command_left_no_evidence";
      readonly part: PartOfRehearsal;
      readonly outcome: OutcomeOfGateNotPassed;
      readonly why: string;
    }
  | { readonly kind: "not_made_ready"; readonly missing: MissingForRehearsal; readonly why: string }
  | { readonly kind: "cut_short"; readonly why: string }
  | { readonly kind: "stopped" };

export type CleaningOfRehearsal =
  { readonly kind: "nothing_left" } | { readonly kind: "left_behind"; readonly why: string };

export type Rehearsal =
  | { readonly kind: "nothing_to_rehearse" }
  | { readonly kind: "not_begun" }
  | (EndingOfRehearsal & { readonly cleaning: CleaningOfRehearsal });

export type TurnToRehearse =
  { readonly status: "taken"; readonly release: () => void } | { readonly status: "held" };

export interface RehearsalTurns {
  take(): Promise<TurnToRehearse>;
}

type NamesOfRehearsal = {
  readonly stream: StreamId;
  readonly setup: EffectRef;
  readonly gates: EffectRef;
};

export type OrderToStop = { readonly told: Promise<unknown>; readonly isTold: () => boolean };

type RehearsalUnderWay = {
  readonly app: Pick<Application, "workspaces" | "gates">;
  readonly project: ProjectConfig;
  readonly names: NamesOfRehearsal;
  readonly stop: OrderToStop;
};

type Ended = { readonly kind: "ended"; readonly ending: EndingOfRehearsal };

type Attempt<Value> = { readonly kind: "made"; readonly value: Value } | Ended;

const STOPPED: Ended = { kind: "ended", ending: { kind: "stopped" } };

const NO_EVIDENCE_KEPT = "The gates kept no evidence of it.";

function nameRehearsal(ids: Pick<IdSource, "of">, { organization, id }: ProjectConfig): NamesOfRehearsal {
  const nameFor = (role: string) =>
    `${PREFIX_OF_REHEARSAL_NAMES}${ids.of(JSON.stringify(["rehearsal of the trunk", role, organization, id]))}`;
  const stream = StreamIdSchema.parse(nameFor("stream"));
  const nameRound = (role: PartOfRehearsal) => ({ stream, id: EffectIdSchema.parse(nameFor(role)) });
  return { stream, setup: nameRound("setup"), gates: nameRound("gates") };
}

// why: an order that came before anyone listened is heard only in the next turn, so whoever listens waits for it; held by "that came before it began makes it touch nothing"
export async function listenForStop(told: Promise<unknown>): Promise<OrderToStop> {
  let hasCome = false;
  void told.then(() => {
    hasCome = true;
  });
  return { told, isTold: () => hasCome };
}

async function clearWhatRehearsalLeaves({
  app,
  project,
  names,
}: RehearsalUnderWay): Promise<CleaningOfRehearsal> {
  const orders = [
    () => app.gates.forgetRound(names.setup),
    () => app.gates.forgetRound(names.gates),
    () => app.workspaces.discard(project, names.stream),
  ];
  const failures: string[] = [];
  for (const order of orders) {
    try {
      await order();
    } catch (failure) {
      failures.push(saidBy(failure));
    }
  }
  return failures.length === 0 ? { kind: "nothing_left" } : { kind: "left_behind", why: failures.join("\n") };
}

async function makeReadyUnlessStopped<Value>(
  { stop }: RehearsalUnderWay,
  missing: MissingForRehearsal,
  make: () => Promise<Value>,
): Promise<Attempt<Value>> {
  try {
    const value = await make();
    return stop.isTold() ? STOPPED : { kind: "made", value };
  } catch (failure) {
    return { kind: "ended", ending: { kind: "not_made_ready", missing, why: saidBy(failure) } };
  }
}

async function endCommandWhenStopped<Value>(
  underWay: RehearsalUnderWay,
  work: Promise<Value>,
): Promise<Attempt<Value>> {
  const made = work.then((value): Attempt<Value> => ({ kind: "made", value }));
  const first = await Promise.race([made, underWay.stop.told.then(() => STOPPED)]);
  if (first.kind === "made") return first;
  // why: a round that had not started its command when it was forgotten starts it later, and finds no workspace; held by "ends a round that starts its command only after it was forgotten, waits for that end and clears what it left"
  await clearWhatRehearsalLeaves(underWay);
  await Promise.allSettled([work]);
  return first;
}

async function explainCommandThatDidNotPass(
  underWay: RehearsalUnderWay,
  request: GateRequest,
  {
    indexInRound,
    ranOutOfTime: _ranOutOfTime,
    times: _times,
    ...outcome
  }: Exclude<EndingOfRound, { kind: "passed" }>,
): Promise<EndingOfRehearsal> {
  const { app, project } = underWay;
  const isOfSetup = project.setup.some((spec) => spec === request.gates[indexInRound]);
  const part = isOfSetup ? "setup" : "gates";
  const tellWithoutEvidence = (why: string): EndingOfRehearsal => ({
    kind: "command_left_no_evidence",
    part,
    outcome,
    why,
  });
  try {
    const asked = await endCommandWhenStopped(underWay, app.gates.evidenceOfFailedGate(request));
    if (asked.kind === "ended") return asked.ending;
    const evidence = asked.value;
    return evidence
      ? { kind: "command_did_not_pass", part, evidence }
      : tellWithoutEvidence(NO_EVIDENCE_KEPT);
  } catch (failure) {
    if (failure instanceof WaitGivenUp) throw failure;
    return tellWithoutEvidence(saidBy(failure));
  }
}

function explainRoundThatThrew(request: GateRequest, failure: unknown): EndingOfRehearsal {
  const why = saidBy(failure);
  if (failure instanceof RoundCutShort) return { kind: "cut_short", why };
  return { kind: "not_made_ready", missing: request.inContainer ? "container" : "round", why };
}

async function rehearseRound(underWay: RehearsalUnderWay, request: GateRequest): Promise<EndingOfRehearsal> {
  let ran: Attempt<EndingOfRound>;
  try {
    ran = await endCommandWhenStopped(underWay, underWay.app.gates.runRound(request));
  } catch (failure) {
    if (failure instanceof WaitGivenUp) throw failure;
    return explainRoundThatThrew(request, failure);
  }
  if (ran.kind === "ended") return ran.ending;
  if (ran.value.kind === "passed") return { kind: "passed" };
  return explainCommandThatDidNotPass(underWay, request, ran.value);
}

async function rehearseInWorkspaceOfTrunk(underWay: RehearsalUnderWay): Promise<EndingOfRehearsal> {
  const { app, project, names } = underWay;
  const { stream } = names;
  const opened = await makeReadyUnlessStopped(underWay, "workspace", () =>
    app.workspaces.prepare(project, stream),
  );
  if (opened.kind === "ended") return opened.ending;
  const workspace = opened.value;

  if (project.container && project.setup.length > 0) {
    const setup = requestSetupOfWorkspace(project, { ref: names.setup, workspace });
    const ending = await rehearseRound(underWay, setup);
    if (ending.kind !== "passed") return ending;
  }

  const taken = await makeReadyUnlessStopped(underWay, "candidate", () =>
    app.workspaces.candidate(project, stream, names.gates.id),
  );
  if (taken.kind === "ended") return taken.ending;
  const asked = await makeReadyUnlessStopped(underWay, "container", () =>
    requestGatesOnCandidate(app, project, { ref: names.gates, workspace }, taken.value),
  );
  return asked.kind === "made" ? rehearseRound(underWay, asked.value) : asked.ending;
}

export async function rehearseTrunk(
  { workspaces, gates, ids }: Pick<Application, "workspaces" | "gates" | "ids">,
  project: ProjectConfig,
  toldToStop: Promise<unknown> = new Promise(() => {}),
): Promise<Rehearsal> {
  if (project.setup.length === 0 && listHeldGates(project).length === 0)
    return { kind: "nothing_to_rehearse" };
  const stop = await listenForStop(toldToStop);
  if (stop.isTold()) return { kind: "not_begun" };
  const underWay = { app: { workspaces, gates }, project, names: nameRehearsal(ids, project), stop };
  const start = await clearWhatRehearsalLeaves(underWay);
  if (stop.isTold()) return { ...STOPPED.ending, cleaning: start };
  const ending: EndingOfRehearsal =
    start.kind === "left_behind"
      ? { kind: "not_made_ready", missing: "clean start", why: start.why }
      : await rehearseInWorkspaceOfTrunk(underWay);
  return { ...ending, cleaning: await clearWhatRehearsalLeaves(underWay) };
}
