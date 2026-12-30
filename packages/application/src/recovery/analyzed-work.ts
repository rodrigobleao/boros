import {
  ABSENT,
  evolve,
  type GateFailure,
  isWhereLadderEnds,
  type Plan,
  type StepFailure,
  type StreamId,
  type StreamState,
} from "@boros/kernel";
import type { JudgeOfWholeChange } from "../briefs/refused-once-committed.ts";
import { readJudgeOfRefusedChange } from "../gates/refused-whole.ts";
import type { Application, StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { listRoundsOfWork, type Round } from "./rounds.ts";

type Body = StoredEvent["body"];

export type WhyRepaired = Extract<
  StepFailure,
  { readonly kind: "review_rejected" | "conflict" | "broken_after_rebase" | "change_refused" }
>;

export type AnalyzedWork = {
  readonly plan: Plan;
  readonly isStepStarted: boolean;
  readonly isWorkInFolder: boolean;
  readonly repairedFor: WhyRepaired | undefined;
  readonly judgeOfChange?: JudgeOfWholeChange;
  readonly refusal: GateFailure | undefined;
  readonly rounds: readonly Round[];
};

const WHY_REPAIRED: ReadonlySet<StepFailure["kind"]> = new Set<WhyRepaired["kind"]>([
  "review_rejected",
  "conflict",
  "broken_after_rebase",
  "change_refused",
]);

function isWhyRepaired(failure: StepFailure | undefined): failure is WhyRepaired {
  return failure !== undefined && WHY_REPAIRED.has(failure.kind);
}

function isRunUnderWay(state: StreamState): boolean {
  return state.status === "running" || (state.status === "stopping" && state.at.status === "running");
}

function hasRunLeftWork(body: Body): boolean {
  switch (body.type) {
    case "RunSucceeded":
    case "RunFailed":
    case "RunOutOfReach":
    case "RunPastLimit":
    case "RunBlockedOutside":
      return true;
    case "PlaceGiven":
      return body.agentBegan;
    case "RunPostponed":
    case "RequestCalledInvalid":
    case "WorkStopped":
      return body.usage.turns > 0;
    default:
      return false;
  }
}

type WhatStateMayCarry = {
  readonly status: StreamState["status"];
  readonly startsClean?: boolean;
  readonly feedback?: StepFailure | undefined;
};

function isWorkInFolderAfter(body: Body, before: StreamState, wasInFolder: boolean): boolean {
  const { startsClean }: WhatStateMayCarry = before;
  if (body.type === "StepSealed") return false;
  if (body.type === "RunStarted" && startsClean === true) return false;
  return wasInFolder || (isRunUnderWay(before) && hasRunLeftWork(body));
}

function isStepStartedAfter({ type }: Body, wasStarted: boolean): boolean {
  if (type === "StepSealed" || type === "StreamReplanned") return false;
  return wasStarted || type === "RunStarted";
}

function isQuestionToAnalyst({ type }: Body): boolean {
  return type === "AnalystAsked" || type === "AnalystAskedAtLadderEnd";
}

function readWhereWorkStands(history: readonly StoredEvent[], ladderEndedOn: StepFailure | undefined) {
  let state: StreamState = ABSENT;
  let isStepStarted = false;
  let isWorkInFolder = false;
  let lastWhyRepaired: WhyRepaired | undefined;
  for (const { body } of history) {
    isStepStarted = isStepStartedAfter(body, isStepStarted);
    isWorkInFolder = isWorkInFolderAfter(body, state, isWorkInFolder);
    state = evolve(state, body);
    const { feedback }: WhatStateMayCarry = state;
    if (isWhyRepaired(feedback)) lastWhyRepaired = feedback;
  }
  if (state.status !== "ready" && !isWhereLadderEnds(state)) {
    throw new Error("The log of the stream holds no ask of an analyst.");
  }
  const whyRepaired = isWhyRepaired(ladderEndedOn) ? ladderEndedOn : lastWhyRepaired;
  const repairedFor = state.allSealed ? whyRepaired : undefined;
  return { plan: state.plan, isStepStarted, isWorkInFolder, repairedFor };
}

function findStandingRefusal(history: readonly StoredEvent[]) {
  const last = history.findLast(({ body }) =>
    ["GatesFailed", "GatesPassed", "StreamReplanned"].includes(body.type),
  );
  if (last?.body.type !== "GatesFailed" || last.body.purpose !== "step") return undefined;
  const { gate, detail } = last.body;
  return { event: last, refusal: { gate, detail } };
}

function findEventThatAskedForRepair(
  history: readonly StoredEvent[],
  why: WhyRepaired | undefined,
): StoredEvent | undefined {
  return history.findLast(({ body }) => {
    const { type, purpose }: { readonly type: Body["type"]; readonly purpose?: string } = body;
    if (why?.kind === "review_rejected") return type === "ReviewRejected";
    if (why?.kind === "change_refused") return purpose === "change" || purpose === "entry";
    return why?.kind === "broken_after_rebase" && purpose === "integration";
  });
}

export function gatherWorkFromLog(
  history: readonly StoredEvent[],
  pathsOfLastSeals: ReadonlyMap<StoredEvent, readonly string[]>,
  ladderEndedOn?: StepFailure,
): AnalyzedWork {
  const work = readWhereWorkStands(history, ladderEndedOn);
  const standing = findStandingRefusal(history);
  const toldApart = new Set([standing?.event, findEventThatAskedForRepair(history, work.repairedFor)]);
  return {
    ...work,
    judgeOfChange: readJudgeOfRefusedChange(history),
    refusal: standing?.refusal,
    rounds: listRoundsOfWork(history, { pathsOfLastSeals, standing: toldApart }),
  };
}

function readFailureLadderEndedOn(question: StoredEvent | undefined): StepFailure | undefined {
  return question?.body.type === "AnalystAskedAtLadderEnd" ? question.body.feedback : undefined;
}

type SealOfStep = { readonly event: StoredEvent; readonly ask: number };

function findLastSealOfEachStep(history: readonly StoredEvent[]): Iterable<SealOfStep> {
  let state: StreamState = ABSENT;
  const seals = new Map<number, SealOfStep>();
  for (const event of history) {
    const { body } = event;
    if (state.status === "sealing" && body.type === "StepSealed") {
      seals.set(body.step, { event, ask: state.ask });
    }
    state = evolve(state, body);
    if (body.type !== "StreamReplanned") continue;
    for (const step of seals.keys()) if (step >= body.step) seals.delete(step);
  }
  return seals.values();
}

export async function readWorkForAnalyst(
  app: Pick<Application, "store" | "workspaces">,
  project: ProjectConfig,
  stream: StreamId,
): Promise<AnalyzedWork> {
  const log = await app.store.transaction((tx) => tx.eventsOf(stream));
  const question = log.findLastIndex(({ body }) => isQuestionToAnalyst(body));
  const history = log.slice(0, question);
  const paths = new Map<StoredEvent, readonly string[]>();
  for (const { event, ask } of findLastSealOfEachStep(history)) {
    paths.set(event, await app.workspaces.pathsChangedBySeal(project, stream, ask));
  }
  return gatherWorkFromLog(history, paths, readFailureLadderEndedOn(log[question]));
}
