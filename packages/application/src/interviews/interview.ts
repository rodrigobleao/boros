import { FIRST_ATTEMPT, type Instant, interviewRoutingOf, type Route, type RunUsage } from "@boros/kernel";
import { cutAgentWordsWithoutKeys, waitUntil } from "../agent/ask-runtime.ts";
import { WaitGivenUp } from "../agent/closing.ts";
import type { RunEnding } from "../agent/run-contract.ts";
import { GUIDE_FILES } from "../briefs/comment-rule.ts";
import { saidBy } from "../log/troubles.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";
import { listNewestAnswersOfIssues } from "../reports/newest-answers-of-issues.ts";
import { NO_ANSWER } from "../requests/interview-fitting.ts";
import type { InterviewAnswerEntry, InterviewEntry, InterviewRunEntry } from "../requests/interview-home.ts";
import { showWordsOnTheirLines } from "../requests/interview-words-shown.ts";
import { MAX_INTERVIEW_COMMAND_CHARS } from "../rounds/interview-brief.ts";
import { type InterviewToAnswer, settleCommandOfInterview } from "../rounds/interview-earlier.ts";
import {
  buildEntryOfInterviewAnswer,
  judgeInterviewAnswer,
  readTextsAtCommit,
} from "../rounds/interview-judged.ts";
import {
  type EndedRunOfInterview,
  findOrStartRunOfInterview,
  type Interviewer,
  type InterviewUnderWay,
  nameRunOfInterview,
  type ProjectAtCommit,
  type QuestionOfInterview,
  type RefusedInterviewAnswer,
} from "../rounds/interview-runs.ts";
import { type Asking, askingAfterUnansweredRun, NOT_WAITED_FOR } from "../rounds/propose-route.ts";
import { readLooksOfProject } from "../rounds/rounds-of-asking.ts";
import { streamsOf } from "../service/front.ts";
import { countWithNoun } from "../shared/text.ts";

export type { InterviewToAnswer } from "../rounds/interview-earlier.ts";

const KEPT_ANSWER_CANNOT_BE_READ =
  "An answer is kept under this id, and this boros cannot read it. Nothing was asked again.";

export type InterviewOutcome =
  | { readonly kind: "answered"; readonly answer: InterviewAnswerEntry }
  | { readonly kind: "held"; readonly until: Instant }
  | { readonly kind: "unanswered"; readonly why: string };

type ProgressOfInterview = {
  readonly asking: Asking;
  readonly routesPutOffNow: readonly Route[];
  readonly refused: RefusedInterviewAnswer | undefined;
  readonly usageOfRuns: readonly RunUsage[];
};

type AfterRunOfInterview =
  InterviewOutcome | { readonly kind: "goes_on"; readonly progress: ProgressOfInterview };

function explainRefusedCommand(command: string): string | undefined {
  const length = `The command has ${countWithNoun(command.length, "character")}`;
  const limit = `the most is ${MAX_INTERVIEW_COMMAND_CHARS}`;
  if (command.length > MAX_INTERVIEW_COMMAND_CHARS) {
    return `${length}, and ${limit}. A command is never cut, so nothing was asked.`;
  }
  if (showWordsOnTheirLines(command).trim() !== "") return undefined;
  return `${length} and says nothing that can be read, and ${limit}. Nothing was asked.`;
}

function endInterviewWithReason(why: string): InterviewOutcome {
  return { kind: "unanswered", why: `${NO_ANSWER} ${cutAgentWordsWithoutKeys(why)}` };
}

function rememberFirstRead<Read>(read: () => Promise<Read>): () => Promise<Read> {
  let first: Promise<Read> | undefined;
  return () => {
    first ??= read();
    return first;
  };
}

async function readProjectForInterview(app: Interviewer, project: ProjectConfig): Promise<ProjectAtCommit> {
  const commit = await app.workspaces.trunkHead(project);
  const textsOfGuideFiles = await readTextsAtCommit(app, project, commit, GUIDE_FILES);
  const histories = (await streamsOf(app, project)).map(({ history }) => history);
  const issuesRead = listNewestAnswersOfIssues(await readLooksOfProject(app, project));
  const now = app.clock.now();
  const { trunk } = project;
  return { trunk, commit, now, textsOfGuideFiles, histories, issuesRead, guidance: app.skills.interview };
}

function keepEntriesTogether({ app }: InterviewUnderWay, ...entries: readonly InterviewEntry[]) {
  return app.store.transaction(async (tx) => {
    for (const entry of entries) await tx.keepInterviewEntry(entry);
  });
}

function goOnUnlessRoutesAreHeld(
  { app }: InterviewUnderWay,
  progress: ProgressOfInterview,
  ending: Extract<RunEnding, { readonly kind: "postponed" }>,
  routesAskedNow: readonly Route[],
): AfterRunOfInterview {
  const { whileHeld } = interviewRoutingOf(app.policy);
  const routesPutOffNow = [...progress.routesPutOffNow, ...routesAskedNow];
  const { asking, until } = askingAfterUnansweredRun(progress.asking, ending, whileHeld);
  const isHeld = until !== undefined && until > app.clock.now();
  // why: a runtime that names an instant that has passed would be asked for ever; held by "asks a route once in an interview, also when its runtime names an instant that has passed"
  if (!isHeld && !routesPutOffNow.includes(asking.route)) {
    return { kind: "goes_on", progress: { ...progress, asking, routesPutOffNow } };
  }
  return { kind: "held", until: waitUntil(app, until === NOT_WAITED_FOR ? undefined : until) };
}

async function takeAnswerOfRun(
  underWay: InterviewUnderWay,
  progress: ProgressOfInterview,
  { report: { session } }: EndedRunOfInterview,
  entryOfRun: InterviewRunEntry,
  given: unknown,
): Promise<AfterRunOfInterview> {
  const { app, project, asked, readProject } = underWay;
  const { route } = progress.asking;
  const { commit: commitRead } = await readProject();
  const judged = await judgeInterviewAnswer(app, project, commitRead, given);
  if (judged.kind !== "passed") {
    await keepEntriesTogether(underWay, entryOfRun);
    if (progress.refused !== undefined) return { kind: "unanswered", why: judged.why };
    const refused = { why: judged.why, runtime: route.runtime, session };
    return { kind: "goes_on", progress: { ...progress, refused } };
  }
  const { usageOfRuns } = progress;
  const answer = buildEntryOfInterviewAnswer(app, project, asked, judged, { commitRead, route, usageOfRuns });
  await keepEntriesTogether(underWay, entryOfRun, answer);
  return { kind: "answered", answer };
}

async function takeEndOfRun(
  underWay: InterviewUnderWay,
  before: ProgressOfInterview,
  { run }: QuestionOfInterview,
  ran: EndedRunOfInterview,
): Promise<AfterRunOfInterview> {
  const { app, project, asked } = underWay;
  const { ending, usage } = ran.report;
  const progress = { ...before, usageOfRuns: [...before.usageOfRuns, usage] };
  const entryOfRun: InterviewRunEntry = {
    kind: "run",
    ...originOfProject(project),
    interview: asked.interview,
    keptAt: app.clock.now(),
    run: run.id,
    usage,
  };
  if (ending.kind === "answered") {
    return takeAnswerOfRun(underWay, progress, ran, entryOfRun, ending.answer);
  }
  await keepEntriesTogether(underWay, entryOfRun);
  return ending.kind === "postponed"
    ? goOnUnlessRoutesAreHeld(underWay, progress, ending, ran.routesAskedNow)
    : endInterviewWithReason(ending.why);
}

async function askUntilInterviewEnds(underWay: InterviewUnderWay): Promise<InterviewOutcome> {
  const { app, project, asked } = underWay;
  const { own } = interviewRoutingOf(app.policy);
  let progress: ProgressOfInterview = {
    asking: { route: own, holds: [] },
    routesPutOffNow: [],
    refused: undefined,
    usageOfRuns: [],
  };
  for (let attempt = FIRST_ATTEMPT; ; attempt += 1) {
    const { asking, refused } = progress;
    const run = nameRunOfInterview(project, asked, attempt);
    const question = { run, attempt, route: asking.route, refused };
    const ran = await findOrStartRunOfInterview(underWay, question);
    if (ran.kind !== "ended") return ran;
    const after = await takeEndOfRun(underWay, progress, question, ran);
    if (after.kind !== "goes_on") return after;
    progress = after.progress;
  }
}

async function askUnlessAnswerIsKept(
  app: Interviewer,
  project: ProjectConfig,
  toAnswer: InterviewToAnswer,
): Promise<InterviewOutcome> {
  const { interview } = toAnswer;
  const kept = await app.store.transaction((tx) => tx.interviewOf(originOfProject(project), interview));
  if (kept.kind === "readable") return { kind: "answered", answer: kept.answer };
  if (kept.kind === "unreadable") return { kind: "unanswered", why: KEPT_ANSWER_CANNOT_BE_READ };
  const settled = await settleCommandOfInterview(app, project, toAnswer);
  if (settled.kind !== "settled") return settled;
  const { asked } = settled;
  const readProject = rememberFirstRead(() => readProjectForInterview(app, project));
  return askUntilInterviewEnds({ app, project, asked, readProject });
}

export async function answerInterview(
  app: Interviewer,
  project: ProjectConfig,
  toAnswer: InterviewToAnswer,
): Promise<InterviewOutcome> {
  const whyRefused = toAnswer.kind === "next_stage" ? undefined : explainRefusedCommand(toAnswer.command);
  if (whyRefused !== undefined) return { kind: "unanswered", why: whyRefused };
  try {
    return await askUnlessAnswerIsKept(app, project, toAnswer);
  } catch (failure) {
    if (failure instanceof WaitGivenUp) throw failure;
    return endInterviewWithReason(saidBy(failure));
  }
}
