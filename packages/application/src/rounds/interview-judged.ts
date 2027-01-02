import type { CommitId, Route, RunUsage } from "@boros/kernel";
import { readMergedStreams } from "../log/merged-streams.ts";
import type { Application } from "../ports.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";
import { checkInterviewAnswer, type InterviewCheck } from "../requests/interview-checks.ts";
import { type GuessedCostOfUnits, guessCostOfUnits } from "../requests/interview-cost.ts";
import {
  type FittedInterviewAnswer,
  fitInterviewAnswer,
  orderPointsByCostOfChange,
} from "../requests/interview-fitting.ts";
import type { InterviewAnswerEntry } from "../requests/interview-home.ts";
import { writeInterviewAsText } from "../requests/interview-shown.ts";
import type { CommandOfInterview } from "./interview-runs.ts";

const CONTROL_CHARACTER = /\p{Cc}/u;

type PassedCheck = Extract<InterviewCheck, { readonly kind: "passed" }>;

export type JudgedInterviewAnswer =
  | {
      readonly kind: "passed";
      readonly checked: PassedCheck;
      readonly expectedCost: GuessedCostOfUnits | undefined;
    }
  | { readonly kind: "refused"; readonly why: string };

export async function readTextsAtCommit(
  { workspaces }: Pick<Application, "workspaces">,
  project: ProjectConfig,
  commit: CommitId,
  paths: readonly string[],
): Promise<Map<string, string | undefined>> {
  const texts = new Map<string, string | undefined>();
  for (const path of new Set(paths)) {
    if (CONTROL_CHARACTER.test(path)) continue;
    texts.set(path, await workspaces.trunkFile(project, path, commit));
  }
  return texts;
}

function listPathsOfSources({ decided, improvements }: FittedInterviewAnswer): string[] {
  return [...decided, ...improvements].flatMap(({ source }) => ("path" in source ? [source.path] : []));
}

export async function judgeInterviewAnswer(
  app: Pick<Application, "store" | "workspaces">,
  project: ProjectConfig,
  commit: CommitId,
  given: unknown,
): Promise<JudgedInterviewAnswer> {
  const reading = fitInterviewAnswer(given);
  if (reading.kind === "refused") return reading;
  const { answer } = reading;
  const files = await readTextsAtCommit(app, project, commit, listPathsOfSources(answer));
  const origin = originOfProject(project);
  const { streams, mergedStreams } = await app.store.transaction(async (tx) => ({
    streams: await tx.streamsOf(origin),
    mergedStreams: await readMergedStreams(tx, origin),
  }));
  const check = checkInterviewAnswer({ answer, streams, files });
  if (check.kind === "refused") return check;
  const decided = orderPointsByCostOfChange(check.answer.decided);
  return {
    kind: "passed",
    checked: { ...check, answer: { ...check.answer, decided } },
    expectedCost: guessCostOfUnits(check.answer.units, mergedStreams),
  };
}

export type RunThatAnswered = {
  readonly commitRead: CommitId;
  readonly route: Route;
  readonly usageOfRuns: readonly RunUsage[];
};

export function buildEntryOfInterviewAnswer(
  { clock }: Pick<Application, "clock">,
  project: ProjectConfig,
  { interview, command, earlier }: CommandOfInterview,
  { checked, expectedCost }: Extract<JudgedInterviewAnswer, { readonly kind: "passed" }>,
  { commitRead, route, usageOfRuns }: RunThatAnswered,
): InterviewAnswerEntry {
  const facts = {
    interview,
    commitRead,
    route,
    ...(expectedCost === undefined ? {} : { expectedCost }),
    research: { kind: "none" } as const,
    ...(earlier === undefined ? {} : { goesOnFrom: { kind: earlier.kind, answer: earlier.interview } }),
  };
  return {
    kind: "answer",
    ...originOfProject(project),
    ...facts,
    keptAt: clock.now(),
    commandAsTyped: command,
    checked,
    shown: writeInterviewAsText({ ...facts, check: checked, usageOfRuns }),
  };
}
