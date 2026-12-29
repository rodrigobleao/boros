import {
  EffectIdSchema,
  FIRST_ATTEMPT,
  FIRST_STEP,
  proposeRoutingOf,
  type Route,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { isolationFor, limitsOf } from "../agent/ask-runtime.ts";
import { tellWhetherModelIsMissing } from "../agent/missing-model.ts";
import type { EffectRef, RunReport, RunRequest } from "../agent/run-contract.ts";
import { PROPOSING } from "../agent/work.ts";
import type { Application, WorkTransaction } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { endingOfLook, type Look } from "../reports/look.ts";
import type { Reading } from "../reports/reading.ts";
import { type Asking, askingAfterUnansweredRun } from "./propose-route.ts";

const MAX_ROUND_RUNS = 2;

// why: that run says whether the other route is held too, and takes the place of none; held by "takes one run more than a proposer of one route, and never another"
const RUNS_ON_OTHER_ROUTE = 1;

export type AskerInRounds = Pick<
  Application,
  "store" | "clock" | "policy" | "runtime" | "isolation" | "troubles"
>;

export type QuestionOfRound = {
  readonly round: string;
  readonly instructions: string;
  readonly opening: string;
  readonly answer: RunRequest["answer"];
};

export type RunOfRound = { readonly run: EffectRef; readonly report: RunReport };

export type WhatLookCameTo = { readonly opened: readonly StreamId[]; readonly reading?: Reading };

function nameRunOfRound(project: ProjectConfig, round: string, attempt: number): EffectRef {
  return {
    stream: StreamIdSchema.parse(project.id),
    id: EffectIdSchema.parse(`${PROPOSING}${round}-${attempt}`),
  };
}

export function recordRunOfLook(
  app: Pick<Application, "clock">,
  tx: WorkTransaction,
  project: ProjectConfig,
  { run, report }: RunOfRound,
  cameTo: WhatLookCameTo,
) {
  const look: Look = {
    run: run.id,
    organization: project.organization,
    project: project.id,
    recordedAt: app.clock.now(),
    usage: report.usage,
    ending: endingOfLook(report.ending),
    ...cameTo,
  };
  return tx.recordLook(look);
}

export function recordRunThatOpenedNothing(
  app: Pick<Application, "clock" | "store">,
  project: ProjectConfig,
  ran: RunOfRound,
): Promise<void> {
  return app.store.transaction((tx) => recordRunOfLook(app, tx, project, ran, { opened: [] }));
}

function buildRequestOfRound(
  app: AskerInRounds,
  project: ProjectConfig,
  { instructions, opening, answer }: QuestionOfRound,
  run: EffectRef,
  attempt: number,
  route: Route,
): RunRequest {
  return {
    run,
    purpose: "propose",
    workspace: { stream: run.stream, path: project.repository },
    step: FIRST_STEP,
    attempt,
    route,
    instructions,
    brief: { opening },
    limits: limitsOf(app),
    isolation: isolationFor(app, project),
    environment: project.environment,
    access: "read",
    answer,
  };
}

export async function askInRounds(
  app: AskerInRounds,
  project: ProjectConfig,
  question: QuestionOfRound,
): Promise<RunOfRound> {
  const { own, whileHeld } = proposeRoutingOf(app.policy);
  let asking: Asking = { route: own, holds: [] };
  let most = MAX_ROUND_RUNS;
  for (let attempt = FIRST_ATTEMPT; ; attempt += 1) {
    const run = nameRunOfRound(project, question.round, attempt);
    const earlier = await app.runtime.resume(run);
    const request = buildRequestOfRound(app, project, question, run, attempt, asking.route);
    const report = earlier ?? (await app.runtime.start(request));
    if (earlier === undefined) tellWhetherModelIsMissing(app, asking.route, report.ending);
    const ran = { run, report };
    if (report.ending.kind === "answered") return ran;
    const next = askingAfterUnansweredRun(asking, report.ending, whileHeld);
    const toOther = next.moved?.standsInFor !== undefined;
    if (toOther) most = MAX_ROUND_RUNS + RUNS_ON_OTHER_ROUTE;
    const isHeld = next.until !== undefined && next.until > app.clock.now();
    const later = isHeld || (earlier === undefined && !toOther);
    if (attempt === most || later) return ran;
    await recordRunThatOpenedNothing(app, project, ran);
    asking = next.asking;
  }
}
