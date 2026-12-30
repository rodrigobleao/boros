import { type CommitId, MAX_OWN_REQUEST_CHARS } from "@boros/kernel";
import { clipTo, refusalOf } from "../agent/ask-runtime.ts";
import type { Application } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import type {
  IssueAnswer,
  IssueAsked,
  IssueRead,
  IssuesAsked,
  PointShown,
  ProofInFile,
} from "../reports/issue-answer.ts";
import { MIN_QUOTE_CHARS, oneLine } from "../shared/text.ts";
import { IssueSaidSchema, type IssuesSaid, type SaidOfIssue } from "./issues-answer.ts";

const MAX_NAME_REPEATED_CHARS = 200;

type TrunkReader = Pick<Application, "workspaces">;

type JudgedAgainst = {
  readonly app: TrunkReader;
  readonly project: ProjectConfig;
  readonly commit: CommitId;
  readonly open: ReadonlySet<number>;
};

const dropAnswer = (why: string): IssueAnswer => ({ kind: "not_known", why });

function repeatName(name: string): string {
  return JSON.stringify(clipTo(oneLine(name), MAX_NAME_REPEATED_CHARS));
}

async function whyQuoteDoesNotHold(
  { app, project, commit }: JudgedAgainst,
  { file, quote }: ProofInFile,
): Promise<string | undefined> {
  if (quote.length < MIN_QUOTE_CHARS) {
    return `its quote of ${repeatName(file)} is shorter than ${MIN_QUOTE_CHARS} characters`;
  }
  const text = await app.workspaces.trunkFile(project, file, commit);
  if (text === undefined) return `the file ${repeatName(file)} is not on the trunk`;
  return oneLine(text).includes(quote) ? undefined : `its quote is not in the file ${repeatName(file)}`;
}

function whyIssueCannotBeNamed({ open }: JudgedAgainst, number: number, named: number): string | undefined {
  if (named === number) return "it names the issue itself";
  return open.has(named) ? undefined : `the issue #${named} that it names is not open`;
}

async function judgeWorkThatIsThere(
  against: JudgedAgainst,
  named: string,
  points: readonly PointShown[],
  missing: string[],
): Promise<IssueAnswer> {
  if (points.length === 0) return dropAnswer("it shows none of what the issue asks");
  const commit = await against.app.workspaces.findCommitOnTrunk(against.project, named, against.commit);
  if (commit === undefined) return dropAnswer(`the commit ${repeatName(named)} is not on the trunk`);
  for (const { proof } of points) {
    const why = await whyQuoteDoesNotHold(against, proof);
    if (why !== undefined) return dropAnswer(why);
  }
  const there = { commit, points: [...points] };
  return missing.length === 0 ? { kind: "done", ...there } : { kind: "partly_done", ...there, missing };
}

function judgeSaidDone(
  against: JudgedAgainst,
  { commit, points }: Extract<SaidOfIssue, { readonly kind: "done" }>,
): Promise<IssueAnswer> {
  const shown = points.flatMap(({ point, proof }) => (proof === undefined ? [] : [{ point, proof }]));
  const missing = points.filter(({ proof }) => proof === undefined).map(({ point }) => point);
  return judgeWorkThatIsThere(against, commit, shown, missing);
}

async function judgeOutOfDate(
  against: JudgedAgainst,
  answer: Extract<SaidOfIssue, { readonly kind: "out_of_date" }>,
): Promise<IssueAnswer> {
  const { proof } = answer;
  if (proof.kind === "file") {
    const why = await whyQuoteDoesNotHold(against, proof);
    return why === undefined ? answer : dropAnswer(why);
  }
  const { app, project } = against;
  const commit = await app.workspaces.findCommitOnTrunk(project, proof.commit, against.commit);
  if (commit === undefined) return dropAnswer(`the commit ${repeatName(proof.commit)} is not on the trunk`);
  return { ...answer, proof: { kind: "commit", commit } };
}

function endWithReferenceToIssue(request: string, number: number): string {
  const reference = `Refs #${number}`;
  return request.endsWith(reference) ? request : `${request}\n\n${reference}`;
}

type RequestOrItsLength =
  | { readonly request: string }
  | { readonly requestTooLong: { readonly chars: number; readonly limit: number } };

export function judgeLengthOfRequest(written: string, number: number): RequestOrItsLength {
  const request = endWithReferenceToIssue(written, number);
  if (request.length <= MAX_OWN_REQUEST_CHARS) return { request };
  return { requestTooLong: { chars: request.length, limit: MAX_OWN_REQUEST_CHARS } };
}

async function judgeWorthDoing(
  against: JudgedAgainst,
  number: number,
  answer: Extract<SaidOfIssue, { readonly kind: "worth_doing" }>,
): Promise<IssueAnswer> {
  for (const named of answer.comesAfter) {
    const why = whyIssueCannotBeNamed(against, number, named);
    if (why !== undefined) return dropAnswer(why);
  }
  const { app, project, commit } = against;
  for (const { path, isNew } of answer.files) {
    if (isNew || (await app.workspaces.trunkFile(project, path, commit)) !== undefined) continue;
    return dropAnswer(`the file ${repeatName(path)} is not on the trunk, and is not said to be new`);
  }
  const { request: written, ...rest } = answer;
  return { ...rest, ...judgeLengthOfRequest(written, number) };
}

async function judgeAnswer(
  against: JudgedAgainst,
  number: number,
  answer: SaidOfIssue,
): Promise<IssueAnswer> {
  switch (answer.kind) {
    case "done":
      return judgeSaidDone(against, answer);
    case "partly_done":
      return judgeWorkThatIsThere(against, answer.commit, answer.points, answer.missing);
    case "same_as": {
      const why = whyIssueCannotBeNamed(against, number, answer.issue);
      return why === undefined ? answer : dropAnswer(why);
    }
    case "out_of_date":
      return judgeOutOfDate(against, answer);
    case "worth_doing":
      return judgeWorthDoing(against, number, answer);
    case "too_large":
    case "needs_decision":
      return answer;
  }
}

export function leaveIssueNotKnown(issue: IssueAsked, why: string): IssueRead {
  return { ...issue, answer: dropAnswer(why) };
}

async function judgeIssue(
  against: JudgedAgainst,
  issue: IssueAsked,
  { issues }: IssuesSaid,
): Promise<IssueRead> {
  const entry = issues.find(({ number }) => number === issue.number);
  if (entry === undefined) return leaveIssueNotKnown(issue, "the reader said nothing of it");
  const said = IssueSaidSchema.safeParse(entry);
  if (!said.success) return leaveIssueNotKnown(issue, refusalOf("it is not in the form asked.", said.error));
  const { suggestion } = said.data;
  const answer = await judgeAnswer(against, issue.number, said.data.answer);
  if (answer.kind === "not_known" || suggestion === undefined) return { ...issue, answer };
  return { ...issue, answer, suggestion };
}

export async function judgeAnswersOfIssues(
  app: TrunkReader,
  project: ProjectConfig,
  { commit, issues }: IssuesAsked,
  open: ReadonlySet<number>,
  said: IssuesSaid,
): Promise<IssueRead[]> {
  const judged: IssueRead[] = [];
  for (const issue of issues) judged.push(await judgeIssue({ app, project, commit, open }, issue, said));
  return judged;
}
