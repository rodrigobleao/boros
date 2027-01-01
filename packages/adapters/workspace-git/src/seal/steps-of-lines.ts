import type { ProjectConfig } from "@boros/application";
import { type CommitId, CommitIdSchema, type NamedLine, type StreamId } from "@boros/kernel";
import { branchHead } from "../candidate/checkout.ts";
import { pathsChangedBetween } from "../reading/changes.ts";
import { askGitAndRefuseCutAnswer, gitOutput, trunkOf } from "../shared/git.ts";
import { COMMIT_ID_AND_MESSAGE_ENDED_BY_ZERO_BYTE, ENTRY_END } from "./seal.ts";
import { listStepsNamedInMessage } from "./seal-message.ts";

type BranchOfStream = Readonly<{ project: ProjectConfig; branch: string; stream: StreamId }>;

type CommitOfStep = Readonly<{ commit: CommitId; step: number }>;

type CommitsOfStream = Readonly<{ fork: string; head: CommitId; ofSteps: readonly CommitOfStep[] }>;

async function readCommitsOfStream({ project, branch, stream }: BranchOfStream): Promise<CommitsOfStream> {
  const { repository } = project;
  const head = await branchHead(repository, branch);
  const fork = await gitOutput(repository, ["merge-base", head, trunkOf(project)]);
  const listed = ["log", COMMIT_ID_AND_MESSAGE_ENDED_BY_ZERO_BYTE, `${fork}..${head}`];
  const ofSteps: CommitOfStep[] = [];
  let earliestStep = Number.POSITIVE_INFINITY;
  for (const entry of (await gitOutput(repository, listed)).split(ENTRY_END)) {
    const [id, ...message] = entry.trim().split("\n");
    for (const step of listStepsNamedInMessage(stream, message)) {
      if (step < earliestStep) {
        earliestStep = step;
        ofSteps.push({ commit: CommitIdSchema.parse(id), step });
      }
    }
  }
  return { fork, head, ofSteps };
}

async function readStepOfEachLine(
  repository: string,
  { fork, head, ofSteps }: CommitsOfStream,
  path: string,
): Promise<ReadonlyMap<number, number>> {
  const stepOfCommit = new Map<string | undefined, number>(ofSteps.map(({ commit, step }) => [commit, step]));
  const asked = ["blame", "--incremental", "--no-textconv", `${fork}..${head}`, "--", path];
  const stepOfLine = new Map<number, number>();
  const { output } = await askGitAndRefuseCutAnswer(repository, asked);
  for (const printed of output.split("\n")) {
    const [commit, , first, count] = printed.split(" ");
    const step = stepOfCommit.get(commit);
    if (step === undefined) continue;
    const start = Number(first);
    for (let line = start; line < start + Number(count); line++) stepOfLine.set(line, step);
  }
  return stepOfLine;
}

async function listStepsThatChangedEachPath(
  repository: string,
  ofSteps: readonly CommitOfStep[],
): Promise<ReadonlyMap<string, readonly number[]>> {
  const steps = new Map<string, number[]>();
  for (const { commit, step } of ofSteps) {
    for (const path of await pathsChangedBetween(repository, `${commit}^`, commit)) {
      steps.set(path, [...(steps.get(path) ?? []), step]);
    }
  }
  return steps;
}

function groupLinesByPath(lines: readonly NamedLine[]): ReadonlyMap<string, readonly number[]> {
  const numbers = new Map<string, number[]>();
  for (const { path, line } of lines) numbers.set(path, [...(numbers.get(path) ?? []), line]);
  return numbers;
}

export async function findStepsBehindLines(
  streamBranch: BranchOfStream,
  judged: CommitId,
  lines: readonly NamedLine[],
): Promise<number[]> {
  const { repository } = streamBranch.project;
  const commits = await readCommitsOfStream(streamBranch);
  const changed = new Set(await pathsChangedBetween(repository, commits.fork, commits.head));
  const differing = new Set(await pathsChangedBetween(repository, commits.head, judged));
  const changers = await listStepsThatChangedEachPath(repository, commits.ofSteps);
  const found = new Set<number>();
  for (const [path, numbers] of groupLinesByPath(lines)) {
    if (!changed.has(path)) continue;
    const stepOfLine = differing.has(path)
      ? new Map<number, number>()
      : await readStepOfEachLine(repository, commits, path);
    for (const line of numbers) {
      const step = stepOfLine.get(line);
      for (const each of step === undefined ? (changers.get(path) ?? []) : [step]) found.add(each);
    }
  }
  return [...found].sort((one, other) => one - other);
}
