import { EffectIdSchema, FIRST_STEP, type Route, StreamIdSchema } from "@boros/kernel";
import { isolationFor, limitsOf, startRunAndTellOpening } from "../agent/ask-runtime.ts";
import type { Brief, EffectRef, RunReport, RunRequest } from "../agent/run-contract.ts";
import { INTERVIEWING } from "../agent/work.ts";
import { gigabytesIn, readDisk } from "../installation/disk.ts";
import type { Application } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { NO_ANSWER } from "../requests/interview-fitting.ts";
import type { InterviewId } from "../requests/interview-home.ts";
import { INTERVIEW_JSON_SCHEMA } from "../requests/interview-json-schema.ts";
import { countWithNoun } from "../shared/text.ts";
import type { EarlierAnswerToTell } from "./earlier-answer-told.ts";
import { type InterviewBriefInput, writeInterviewBrief } from "./interview-brief.ts";

type EarlierAnswerOfInterview = EarlierAnswerToTell & { readonly interview: InterviewId };

export type CommandOfInterview = {
  readonly interview: InterviewId;
  readonly command: string;
  readonly earlier?: EarlierAnswerOfInterview;
};

export type ProjectAtCommit = Omit<InterviewBriefInput, "command" | "earlier" | "whyFirstAnswerWasRefused">;

export type Interviewer = Pick<
  Application,
  | "store"
  | "clock"
  | "policy"
  | "runtime"
  | "workspaces"
  | "skills"
  | "isolation"
  | "knownPlaces"
  | "disk"
  | "troubles"
>;

export type InterviewUnderWay = {
  readonly app: Interviewer;
  readonly project: ProjectConfig;
  readonly asked: CommandOfInterview;
  readonly readProject: () => Promise<ProjectAtCommit>;
};

export type RefusedInterviewAnswer = {
  readonly why: string;
  readonly runtime: Route["runtime"];
  readonly session: RunReport["session"];
};

export type QuestionOfInterview = {
  readonly run: EffectRef;
  readonly attempt: number;
  readonly route: Route;
  readonly refused: RefusedInterviewAnswer | undefined;
};

export type EndedRunOfInterview = {
  readonly kind: "ended";
  readonly report: RunReport;
  readonly routesAskedNow: readonly Route[];
};

type NotStarted = { readonly kind: "unanswered"; readonly why: string };

export function nameRunOfInterview(
  project: ProjectConfig,
  { interview }: CommandOfInterview,
  attempt: number,
): EffectRef {
  return {
    stream: StreamIdSchema.parse(project.id),
    id: EffectIdSchema.parse(`${INTERVIEWING}${interview}-${attempt}`),
  };
}

async function explainDiskTooShort({ app }: InterviewUnderWay): Promise<NotStarted | undefined> {
  const disk = await readDisk(app);
  if (disk.kind !== "short") return undefined;
  const floor = `under the floor of ${app.policy.disk.floorGigabytes} GB of the policy`;
  const why = `${NO_ANSWER} The disk of the data folder has ${gigabytesIn(disk.freeBytes)} GB free, ${floor}: no run starts until there is room again.`;
  return { kind: "unanswered", why };
}

async function writeBriefOfQuestion(
  { asked, readProject }: InterviewUnderWay,
  { refused }: QuestionOfInterview,
): Promise<{ readonly kind: "written"; readonly brief: Brief } | NotStarted> {
  const project = await readProject();
  const written = writeInterviewBrief({
    ...project,
    command: asked.command,
    earlier: asked.earlier,
    whyFirstAnswerWasRefused: refused?.why,
  });
  if (written.kind === "written") return written;
  const why = `${NO_ANSWER} What its run has to be told is ${countWithNoun(written.chars, "character")} long, and the most is ${written.mostChars}.`;
  return { kind: "unanswered", why };
}

function buildRequestOfInterview(
  { app, project, asked }: InterviewUnderWay,
  { run, attempt, route, refused }: QuestionOfInterview,
  brief: Brief,
): RunRequest {
  const session = refused?.runtime === route.runtime ? refused.session : undefined;
  return {
    run,
    purpose: "interview",
    workspace: { stream: run.stream, path: project.repository },
    step: FIRST_STEP,
    attempt,
    route,
    instructions: asked.command,
    brief,
    ...(session === undefined ? {} : { session }),
    limits: limitsOf(app),
    ...isolationFor(app, project),
    environment: project.environment,
    access: "read",
    answer: INTERVIEW_JSON_SCHEMA,
  };
}

export async function findOrStartRunOfInterview(
  underWay: InterviewUnderWay,
  question: QuestionOfInterview,
): Promise<EndedRunOfInterview | NotStarted> {
  const { app } = underWay;
  const earlier = await app.runtime.resume(question.run);
  if (earlier !== undefined) return { kind: "ended", report: earlier, routesAskedNow: [] };
  const tooShort = await explainDiskTooShort(underWay);
  if (tooShort !== undefined) return tooShort;
  const written = await writeBriefOfQuestion(underWay, question);
  if (written.kind !== "written") return written;
  const request = buildRequestOfInterview(underWay, question, written.brief);
  const report = await startRunAndTellOpening(app, request);
  return { kind: "ended", report, routesAskedNow: [question.route] };
}
