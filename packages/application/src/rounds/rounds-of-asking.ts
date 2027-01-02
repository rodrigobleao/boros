import {
  EffectIdSchema,
  FIRST_ATTEMPT,
  FIRST_STEP,
  type Instant,
  NO_USAGE,
  proposeRoutingOf,
  type Route,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import type { z } from "zod";
import { clip, isolationFor, limitsOf, refusalOf } from "../agent/ask-runtime.ts";
import { WaitGivenUp } from "../agent/closing.ts";
import { tellWhetherModelIsMissing } from "../agent/missing-model.ts";
import type { EffectRef, RunReport, RunRequest } from "../agent/run-contract.ts";
import { isProposing, PROPOSING } from "../agent/work.ts";
import { saidBy } from "../log/troubles.ts";
import type { Application, WorkTransaction } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { Reading } from "../readings/reading.ts";
import type { ResearchOfWeek, WeekReading } from "../readings/week-reading.ts";
import type { IssuesReading } from "../reports/issue-answer.ts";
import { endingOfLook, type Look } from "../reports/look.ts";
import { type Asking, askingAfterUnansweredRun } from "../rounds/propose-route.ts";

const MAX_ROUND_RUNS = 2;

const NO_ANSWER = "The reader ended without the findings that were asked.";

// why: that run says whether the other route is held too, and takes the place of none; held by "takes one run more than a proposer of one route, and never another"
const RUNS_ON_OTHER_ROUTE = 1;

const PLACE_OF_SECOND_QUESTION = "again";

export type AskerInRounds = Pick<
  Application,
  "store" | "clock" | "policy" | "runtime" | "isolation" | "knownPlaces" | "troubles"
>;

export type QuestionOfRound = {
  readonly round: string;
  readonly instructions: string;
  readonly opening: string;
  readonly answer: RunRequest["answer"];
};

export type SecondQuestionOfRound = QuestionOfRound & { readonly followUp: string };

export type RunOfRound = { readonly run: EffectRef; readonly report: RunReport };

export type LastRunOfRound = RunOfRound & {
  readonly route: Route;
  readonly isRoundSpent?: boolean;
  readonly heldUntil?: Instant | undefined;
};

export type WhatLookCameTo = {
  readonly opened: readonly StreamId[];
  readonly reading?: Reading;
  readonly week?: WeekReading;
  readonly research?: ResearchOfWeek;
  readonly issues?: IssuesReading;
};

export function readLooksOfProject(
  app: Pick<Application, "store">,
  { organization, id }: ProjectConfig,
): Promise<Look[]> {
  return app.store.transaction((tx) => tx.looksOf({ organization, project: id }));
}

export async function listReadingsUnderWay(
  app: Pick<Application, "underWay">,
  { id }: ProjectConfig,
): Promise<string[]> {
  const runs = await app.underWay.listRunsUnderWayOfStream(StreamIdSchema.parse(id));
  return runs.filter(isProposing).map((run) => run.id);
}

export function isRunOfRound(run: string, round: string): boolean {
  return run.startsWith(`${PROPOSING}${round}-`);
}

export function hasRoundHadItsRuns(
  { policy }: Pick<Application, "policy">,
  looks: readonly Look[],
  round: string,
): boolean {
  const endings = looks.filter(({ run }) => isRunOfRound(run, round)).map(({ ending }) => ending);
  const goesToOtherRoute = endings.includes("postponed") && proposeRoutingOf(policy).whileHeld !== undefined;
  const most = goesToOtherRoute ? MAX_ROUND_RUNS + RUNS_ON_OTHER_ROUTE : MAX_ROUND_RUNS;
  return endings.includes("answered") || endings.length >= most;
}

export function recordLookWithoutRun(
  app: Pick<Application, "clock" | "store">,
  project: ProjectConfig,
  name: string,
  cameTo: Omit<WhatLookCameTo, "opened">,
): Promise<void> {
  const look: Look = {
    run: EffectIdSchema.parse(`${PROPOSING}${name}`),
    organization: project.organization,
    project: project.id,
    recordedAt: app.clock.now(),
    usage: NO_USAGE,
    ending: "answered",
    opened: [],
    ...cameTo,
  };
  return app.store.transaction((tx) => tx.recordLook(look));
}

export function nameRunOfRound(
  project: ProjectConfig,
  round: string,
  place: number | typeof PLACE_OF_SECOND_QUESTION,
): EffectRef {
  return {
    stream: StreamIdSchema.parse(project.id),
    id: EffectIdSchema.parse(`${PROPOSING}${round}-${place}`),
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
    ...isolationFor(app, project),
    environment: project.environment,
    access: "read",
    answer,
  };
}

function keepInstantToCome(until: Instant | undefined, now: Instant): Instant | undefined {
  return until !== undefined && until > now ? until : undefined;
}

export async function askInRounds(
  app: AskerInRounds,
  project: ProjectConfig,
  question: QuestionOfRound,
): Promise<LastRunOfRound> {
  const { own, whileHeld } = proposeRoutingOf(app.policy);
  let asking: Asking = { route: own, holds: [] };
  let most = MAX_ROUND_RUNS;
  for (let attempt = FIRST_ATTEMPT; ; attempt += 1) {
    const run = nameRunOfRound(project, question.round, attempt);
    const earlier = await app.runtime.resume(run);
    const request = buildRequestOfRound(app, project, question, run, attempt, asking.route);
    const report = earlier ?? (await app.runtime.start(request));
    if (earlier === undefined) tellWhetherModelIsMissing(app, asking.route, report.ending);
    const ran = { run, report, route: asking.route };
    if (report.ending.kind === "answered") return ran;
    const next = askingAfterUnansweredRun(asking, report.ending, whileHeld);
    const toOther = next.moved?.standsInFor !== undefined;
    if (toOther) most = MAX_ROUND_RUNS + RUNS_ON_OTHER_ROUTE;
    const heldUntil = keepInstantToCome(next.until, app.clock.now());
    const later = heldUntil !== undefined || (earlier === undefined && !toOther);
    const isRoundSpent = attempt === most;
    if (isRoundSpent || later) return { ...ran, isRoundSpent, heldUntil };
    await recordRunThatOpenedNothing(app, project, ran);
    asking = next.asking;
  }
}

async function startRunOfSecondQuestion(app: AskerInRounds, request: RunRequest): Promise<RunReport> {
  try {
    const report = await app.runtime.start(request);
    tellWhetherModelIsMissing(app, request.route, report.ending);
    return report;
  } catch (failure) {
    if (failure instanceof WaitGivenUp) throw failure;
    return { ending: { kind: "failed", why: clip(saidBy(failure)) }, usage: NO_USAGE };
  }
}

export async function findRunOfSecondQuestion(
  app: AskerInRounds,
  project: ProjectConfig,
  round: string,
): Promise<RunOfRound | undefined> {
  const run = nameRunOfRound(project, round, PLACE_OF_SECOND_QUESTION);
  const report = await app.runtime.resume(run);
  return report === undefined ? undefined : { run, report };
}

export async function askSecondQuestionOfRound(
  app: AskerInRounds,
  project: ProjectConfig,
  question: SecondQuestionOfRound,
  { route, report: { session } }: LastRunOfRound,
): Promise<RunOfRound> {
  const { round, opening, followUp } = question;
  const run = nameRunOfRound(project, round, PLACE_OF_SECOND_QUESTION);
  const request: RunRequest = {
    ...buildRequestOfRound(app, project, question, run, FIRST_ATTEMPT, route),
    brief: { opening, followUp },
    ...(session === undefined ? {} : { session }),
  };
  return { run, report: await startRunOfSecondQuestion(app, request) };
}

type AskingOfReader<Answer> = {
  readonly question: QuestionOfRound;
  readonly schema: z.ZodType<Answer>;
  readonly notRead: string;
};

type SaidByReader<Answer> =
  | { readonly kind: "answered"; readonly ran: RunOfRound; readonly answer: Answer }
  | { readonly kind: "not_read"; readonly problems: readonly string[] };

export async function askReaderOfWork<Answer>(
  app: AskerInRounds,
  project: ProjectConfig,
  { question, schema, notRead }: AskingOfReader<Answer>,
): Promise<SaidByReader<Answer>> {
  const ran = await askInRounds(app, project, question);
  const { ending } = ran.report;
  if (ending.kind !== "answered") {
    await recordRunThatOpenedNothing(app, project, ran);
    return { kind: "not_read", problems: [`${notRead} ${clip(ending.why)}`] };
  }
  const answer = schema.safeParse(ending.answer);
  if (!answer.success) {
    await recordRunThatOpenedNothing(app, project, ran);
    return { kind: "not_read", problems: [refusalOf(NO_ANSWER, answer.error)] };
  }
  return { kind: "answered", ran, answer: answer.data };
}
