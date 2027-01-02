import { type CommitId, type Instant, MS_PER_DAY } from "@boros/kernel";
import type { Application } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import {
  findWorkOfAnswer,
  type IssueAnswer,
  type IssueAsked,
  IssueAskedSchema,
} from "../reports/issue-answer.ts";
import type { AnswerOfIssue, AnswersOfIssues } from "../reports/newest-answers-of-issues.ts";
import type { CommentOfIssue, OpenIssue } from "../service/open-issues.ts";

export const DAYS_BEFORE_READ_AGAIN = 7;

const LIMITS_THAT_DROPPED_AN_ANSWER_CHARS = [2_000, 8_000];

const REASONS_OF_ANSWERS_DROPPED_FOR_LENGTH: ReadonlySet<string> = new Set(
  LIMITS_THAT_DROPPED_AN_ANSWER_CHARS.flatMap((limit) => [
    `its request and the reference to the issue pass ${limit} characters`,
    `it is not in the form asked. What was wrong: answer.request (Too big: expected string to have <=${limit} characters).`,
  ]),
);

export type IssueToRead = OpenIssue & { readonly comments: readonly Omit<CommentOfIssue, "writtenAt">[] };

type Finder = Pick<Application, "openIssues" | "workspaces" | "ids">;
type AnsweredIssue = { readonly issue: OpenIssue; readonly last: AnswerOfIssue };

export type IssuesToChooseFrom = {
  readonly issues: readonly OpenIssue[];
  readonly answers: AnswersOfIssues;
  readonly trunk: CommitId;
  readonly now: Instant;
  readonly most: number;
};

type ListPathsChangedSince = (commit: CommitId) => Promise<readonly string[] | undefined>;

export async function readIssueWithComments(
  app: Pick<Application, "openIssues">,
  project: ProjectConfig,
  issue: OpenIssue,
): Promise<IssueToRead> {
  const comments = await app.openIssues.listCommentsOfIssue(project, issue.number);
  // why: what an issue says is known by its digest, and another field in it would have every issue read again; held by "keeps the digest that an issue had before its comments said when they were written"
  return { ...issue, comments: comments.map(({ by, text }) => ({ by, text })) };
}

function digestIssue(app: Pick<Application, "ids">, issue: IssueToRead): string {
  const { title, text, labels, comments } = issue;
  return app.ids.of(JSON.stringify([title, text, labels.toSorted(), comments]));
}

export function nameIssueAsAsked(app: Pick<Application, "ids">, issue: IssueToRead): IssueAsked {
  return IssueAskedSchema.parse({ ...issue, digest: digestIssue(app, issue) });
}

type AnswerThatIsKnown = Exclude<IssueAnswer, { readonly kind: "not_known" }>;

function listFilesOfProof(answer: AnswerThatIsKnown): string[] {
  switch (answer.kind) {
    case "partly_done":
      return answer.points.map(({ proof }) => proof.file);
    case "out_of_date":
      return answer.proof.kind === "file" ? [answer.proof.file] : [];
    case "worth_doing":
    case "done":
    case "same_as":
    case "too_large":
    case "needs_decision":
      return [];
  }
}

function listFilesThatOutdateAnswer(answer: AnswerThatIsKnown): string[] {
  const said = findWorkOfAnswer(answer);
  if (said.kind !== "said") return listFilesOfProof(answer);
  const { files, flaw } = said.work;
  const touched = files.map(({ path }) => path);
  return [...listFilesOfProof(answer), ...touched, ...(flaw === undefined ? [] : [flaw.file])];
}

async function isAnswerLeftBehind(
  { answer, commit, readAt }: AnswerOfIssue,
  now: Instant,
  listPathsChangedSince: ListPathsChangedSince,
): Promise<boolean> {
  if (answer.kind === "not_known" && REASONS_OF_ANSWERS_DROPPED_FOR_LENGTH.has(answer.why)) return true;
  if (findWorkOfAnswer(answer).kind === "written_before_it_was_asked") return true;
  if (readAt > now - DAYS_BEFORE_READ_AGAIN * MS_PER_DAY) return false;
  if (answer.kind === "not_known") return true;
  const files = listFilesThatOutdateAnswer(answer);
  if (files.length === 0) return false;
  const changed = await listPathsChangedSince(commit);
  return changed === undefined || files.some((file) => changed.includes(file));
}

function rememberPathsChangedOnTrunk(
  app: Finder,
  project: ProjectConfig,
  readTrunk: () => Promise<CommitId>,
): ListPathsChangedSince {
  const asked = new Map<CommitId, ReturnType<ListPathsChangedSince>>();
  const listPathsChanged: ListPathsChangedSince = async (commit) =>
    app.workspaces.listPathsChangedOnTrunk(project, commit, await readTrunk());
  return (commit) => {
    const changed = asked.get(commit) ?? listPathsChanged(commit);
    asked.set(commit, changed);
    return changed;
  };
}

export function hasLabelOfProject({ issues }: ProjectConfig, { labels }: OpenIssue): boolean {
  const wanted = issues?.label.toLowerCase();
  return labels.some((label) => label.toLowerCase() === wanted);
}

function listAnsweredIssues(issues: readonly OpenIssue[], answers: AnswersOfIssues): AnsweredIssue[] {
  return issues.flatMap((issue) => {
    const last = answers.get(issue.number);
    return last === undefined ? [] : [{ issue, last }];
  });
}

async function compareIssueWithItsAnswer(
  app: Finder,
  project: ProjectConfig,
  { issue, last }: AnsweredIssue,
  now: Instant,
  listPathsChangedSince: ListPathsChangedSince,
): Promise<{ readonly isOutOfDate: boolean; readonly read: IssueToRead | undefined }> {
  const mayHaveChanged = issue.changedAt !== last.changedAt;
  const read = mayHaveChanged ? await readIssueWithComments(app, project, issue) : undefined;
  const hasChanged = read !== undefined && digestIssue(app, read) !== last.digest;
  return { isOutOfDate: hasChanged || (await isAnswerLeftBehind(last, now, listPathsChangedSince)), read };
}

export type IssuesCompared = {
  readonly due: readonly IssueToRead[];
  readonly unchanged: readonly OpenIssue[];
};

export async function findIssuesDue(
  app: Finder,
  project: ProjectConfig,
  { issues, answers, trunk, now, most }: IssuesToChooseFrom,
): Promise<IssuesCompared> {
  const due: IssueToRead[] = [];
  const unchanged: OpenIssue[] = [];
  const listPathsChangedSince = rememberPathsChangedOnTrunk(app, project, async () => trunk);
  const compareEachWithItsAnswer = (each: AnsweredIssue) =>
    compareIssueWithItsAnswer(app, project, each, now, listPathsChangedSince);
  const gatherIssuesDue = async (among: readonly OpenIssue[]): Promise<void> => {
    const neverRead = among.filter(({ number }) => !answers.has(number));
    for (const issue of neverRead.slice(0, most - due.length)) {
      due.push(await readIssueWithComments(app, project, issue));
    }
    const answered = listAnsweredIssues(among, answers);
    for (const each of answered.sort((one, other) => one.last.readAt - other.last.readAt)) {
      if (due.length >= most) break;
      const { isOutOfDate, read } = await compareEachWithItsAnswer(each);
      if (isOutOfDate) due.push(read ?? (await readIssueWithComments(app, project, each.issue)));
      else if (read !== undefined) unchanged.push(each.issue);
    }
  };
  await gatherIssuesDue(issues.filter((issue) => hasLabelOfProject(project, issue)));
  await gatherIssuesDue(issues.filter((issue) => !hasLabelOfProject(project, issue)));
  return { due, unchanged };
}

export async function findIssuesWithStandingAnswer(
  app: Finder,
  project: ProjectConfig,
  { issues, answers, now }: Pick<IssuesToChooseFrom, "issues" | "answers" | "now">,
): Promise<ReadonlySet<number>> {
  let trunk: Promise<CommitId> | undefined;
  // why: reading the trunk asks the remote of the project, and most answers are too new for the trunk to matter; held by "asks the trunk nothing while every answer is too new for it to matter, and then reads its head once"
  const readTrunkOnce = (): Promise<CommitId> => {
    trunk ??= app.workspaces.trunkHead(project);
    return trunk;
  };
  const listPathsChangedSince = rememberPathsChangedOnTrunk(app, project, readTrunkOnce);
  const standing = new Set<number>();
  for (const each of listAnsweredIssues(issues, answers)) {
    if (each.last.answer.kind === "not_known") continue;
    const { isOutOfDate } = await compareIssueWithItsAnswer(app, project, each, now, listPathsChangedSince);
    if (!isOutOfDate) standing.add(each.issue.number);
  }
  return standing;
}
