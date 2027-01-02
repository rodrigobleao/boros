import { type CommitId, type FilesOfStream, isOpen } from "@boros/kernel";
import { intentOfRequest } from "../log/history.ts";
import { commitLinesAskedIn } from "../merge/commit-lines.ts";
import type { Application, StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { findWorkOfAnswer } from "../reports/issue-answer.ts";
import type { AnswersOfIssues } from "../reports/newest-answers-of-issues.ts";
import type { StreamReading } from "../service/streams-read.ts";

type History = readonly StoredEvent[];

function findLastCommitOfStream(history: History): CommitId | undefined {
  const last = history.findLast(({ body }) => body.type === "StepSealed" || body.type === "StreamRebased");
  if (last?.body.type === "StepSealed") return last.body.commit;
  return last?.body.type === "StreamRebased" ? last.body.head : undefined;
}

function listPathsOfNewestPlan(history: History): readonly string[] {
  const plans = history.flatMap(({ body }) => {
    if (body.type === "StreamPlanned") return [body.plan];
    return body.type === "StreamReplanned" ? [body.steps] : [];
  });
  return (plans.at(-1) ?? []).flatMap(({ paths }) => paths ?? []);
}

function listIssuesOfStream(history: History): number[] {
  const askedIn = history.flatMap(({ body }) =>
    body.type === "StreamOpened" && body.askedIn?.number !== undefined ? [body.askedIn.number] : [],
  );
  const named = commitLinesAskedIn(intentOfRequest(history)).map((line) => Number(line.split("#")[1]));
  return [...askedIn, ...named];
}

function listFilesOfItsIssues(history: History, answers: AnswersOfIssues): string[] {
  return listIssuesOfStream(history).flatMap((number) => {
    const read = answers.get(number);
    if (read === undefined) return [];
    const said = findWorkOfAnswer(read.answer);
    return said.kind === "said" ? said.work.files.map(({ path }) => path) : [];
  });
}

export async function listFilesOfOpenStreams(
  app: Pick<Application, "workspaces">,
  project: ProjectConfig,
  streams: readonly StreamReading[],
  answers: AnswersOfIssues,
): Promise<FilesOfStream[]> {
  const files: FilesOfStream[] = [];
  for (const { id, history } of streams.filter(({ state }) => isOpen(state))) {
    const head = findLastCommitOfStream(history);
    const changed = head === undefined ? [] : (await app.workspaces.changes(project, id, head)).paths;
    const saidToTouch = [...listPathsOfNewestPlan(history), ...listFilesOfItsIssues(history, answers)];
    files.push({ stream: id, changed, saidToTouch });
  }
  return files;
}
