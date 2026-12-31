import type { Instant } from "@boros/kernel";
import { clip, cutAgentWordsWithoutKeys, refusalOf, waitUntil } from "../agent/ask-runtime.ts";
import { WaitGivenUp } from "../agent/closing.ts";
import type { RunEnding } from "../agent/run-contract.ts";
import { readDisk } from "../installation/disk.ts";
import { saidBy } from "../log/troubles.ts";
import { isProjectHeldBack } from "../orders/what-holds-back.ts";
import type { Application } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { IssueRead, IssuesAsked } from "../reports/issue-answer.ts";
import type { Look } from "../reports/look.ts";
import { listNewestAnswersOfIssues } from "../reports/newest-answers-of-issues.ts";
import {
  askInRounds,
  type LastRunOfRound,
  type QuestionOfRound,
  type RunOfRound,
  readLooksOfProject,
  recordLookWithoutRun,
  recordRunOfLook,
  recordRunThatOpenedNothing,
} from "../rounds/rounds-of-asking.ts";
import { streamsOf } from "../service/front.ts";
import type { OpenIssue, OpenIssuesListed } from "../service/open-issues.ts";
import { countWithNoun } from "../shared/text.ts";
import { ISSUES_JSON_SCHEMA, IssuesSaidSchema } from "./issues-answer.ts";
import { describeIssuesToRead, writeIssuesBrief } from "./issues-brief.ts";
import { findIssuesDue, type IssueToRead, nameIssueAsAsked, readIssueWithComments } from "./issues-due.ts";
import { judgeAnswersOfIssues, leaveIssueNotKnown } from "./issues-judgement.ts";
import { askAgainForRequestsTooLong } from "./issues-requests-again.ts";
import {
  countIssuesReadInLastDay,
  findIssuesThatAwaitEachOther,
  findReadingPutOff,
  findRoundUnderWay,
  nameRecordOfIssuesClosed,
  nameRoundOfIssues,
} from "./issues-rounds.ts";

export const MAX_ISSUES_OF_A_RUN = 5;

const NO_ANSWER = "The reader ended without the answers that were asked.";

export type ReadingOfIssues = { readonly problems: readonly string[] };

type ReaderOfIssues = Pick<
  Application,
  | "store"
  | "clock"
  | "ids"
  | "policy"
  | "runtime"
  | "skills"
  | "isolation"
  | "knownPlaces"
  | "disk"
  | "openIssues"
  | "workspaces"
  | "troubles"
>;

type Round = {
  readonly asked: IssuesAsked;
  readonly issues: readonly IssueToRead[];
  readonly listed: OpenIssuesListed;
};

async function recordIssuesUnchanged(
  app: ReaderOfIssues,
  project: ProjectConfig,
  now: Instant,
  unchanged: readonly OpenIssue[],
): Promise<void> {
  if (unchanged.length === 0) return;
  const issues = unchanged.map(({ number, changedAt }) => ({ number, changedAt }));
  const name = `${nameRoundOfIssues(now)}-unchanged`;
  await recordLookWithoutRun(app, project, name, { issues: { kind: "unchanged", issues } });
}

async function recordIssuesClosed(
  app: ReaderOfIssues,
  project: ProjectConfig,
  looks: readonly Look[],
  { issues: listed, isWhole }: OpenIssuesListed,
): Promise<void> {
  if (!isWhole) return;
  const open = new Set(listed.map(({ number }) => number));
  const closed = [...listNewestAnswersOfIssues(looks).values()].filter(
    ({ number, answer }) => answer.kind === "needs_decision" && !open.has(number),
  );
  if (closed.length === 0) return;
  const issues = closed.map(({ number }) => ({ number }));
  const name = nameRecordOfIssuesClosed(app, closed);
  await recordLookWithoutRun(app, project, name, { issues: { kind: "closed", issues } });
}

async function openRoundOfIssuesDue(
  app: ReaderOfIssues,
  project: ProjectConfig,
  looks: readonly Look[],
  listed: OpenIssuesListed,
  most: number,
): Promise<Round | undefined> {
  const now = app.clock.now();
  const trunk = await app.workspaces.trunkHead(project);
  const answers = listNewestAnswersOfIssues(looks);
  const choice = { issues: listed.issues, answers, trunk, now, most };
  const { due: issues, unchanged } = await findIssuesDue(app, project, choice);
  await recordIssuesUnchanged(app, project, now, unchanged);
  if (issues.length === 0) return undefined;
  const asked: IssuesAsked = {
    kind: "asked",
    round: nameRoundOfIssues(now),
    commit: trunk,
    issues: issues.map((issue) => nameIssueAsAsked(app, issue)),
  };
  await recordLookWithoutRun(app, project, `${asked.round}-asked`, { issues: asked });
  return { asked, issues, listed };
}

async function goOnWithRound(
  app: ReaderOfIssues,
  project: ProjectConfig,
  asked: IssuesAsked,
  listed: OpenIssuesListed,
): Promise<Round> {
  const numbers = new Set(asked.issues.map(({ number }) => number));
  const issues: IssueToRead[] = [];
  for (const issue of listed.issues.filter(({ number }) => numbers.has(number))) {
    issues.push(await readIssueWithComments(app, project, issue));
  }
  return { asked, issues, listed };
}

async function writeQuestionOfRound(
  app: ReaderOfIssues,
  project: ProjectConfig,
  { asked, issues, listed }: Round,
): Promise<QuestionOfRound> {
  const histories = (await streamsOf(app, project)).map(({ history }) => history);
  const opening = writeIssuesBrief({
    issues,
    listed,
    histories,
    trunk: project.trunk,
    commit: asked.commit,
    now: app.clock.now(),
    guidance: app.skills.issues,
  });
  return {
    round: asked.round,
    instructions: describeIssuesToRead(issues),
    opening,
    answer: ISSUES_JSON_SCHEMA,
  };
}

async function recordAnswers(
  app: ReaderOfIssues,
  project: ProjectConfig,
  { round, commit }: IssuesAsked,
  ran: LastRunOfRound,
  answers: readonly IssueRead[],
  again?: RunOfRound,
): Promise<string[]> {
  const issues = [...answers];
  await app.store.transaction(async (tx) => {
    await recordRunOfLook(app, tx, project, ran, {
      opened: [],
      issues: { kind: "read", round, commit, issues },
    });
    if (again !== undefined) await recordRunOfLook(app, tx, project, again, { opened: [] });
  });
  return issues.flatMap(({ number, answer }) =>
    answer.kind === "not_known" ? [`What was said of the issue #${number} was dropped: ${answer.why}`] : [],
  );
}

async function recordRunWithoutAnswer(
  app: ReaderOfIssues,
  project: ProjectConfig,
  asked: IssuesAsked,
  ran: LastRunOfRound,
  ending: Exclude<RunEnding, { readonly kind: "answered" }>,
): Promise<string[]> {
  const why = cutAgentWordsWithoutKeys(ending.why);
  const problems = [`The open issues were not read. ${why}`];
  if (!ran.isRoundSpent && ran.heldUntil === undefined) {
    await recordRunThatOpenedNothing(app, project, ran);
    return problems;
  }
  if (ending.kind === "postponed") {
    const until = waitUntil(app, ran.heldUntil ?? ending.until);
    const issues = { kind: "put_off", round: asked.round, until, why } as const;
    await app.store.transaction((tx) => recordRunOfLook(app, tx, project, ran, { opened: [], issues }));
    return problems;
  }
  const unread = asked.issues.map((issue) => leaveIssueNotKnown(issue, `its reader gave no answer. ${why}`));
  await recordAnswers(app, project, asked, ran, unread);
  return problems;
}

async function tellIssuesThatAwaitEachOther(
  app: ReaderOfIssues,
  project: ProjectConfig,
  open: ReadonlySet<number>,
): Promise<string[]> {
  const answers = [...listNewestAnswersOfIssues(await readLooksOfProject(app, project))];
  return findIssuesThatAwaitEachOther(new Map(answers.filter(([number]) => open.has(number)))).map(
    ([one, other]) => `The issues #${one} and #${other} each say that the other has to come first.`,
  );
}

async function askAboutRound(app: ReaderOfIssues, project: ProjectConfig, round: Round): Promise<string[]> {
  const { asked, listed } = round;
  const ran = await askInRounds(app, project, await writeQuestionOfRound(app, project, round));
  const { ending } = ran.report;
  if (ending.kind !== "answered") return recordRunWithoutAnswer(app, project, asked, ran, ending);
  const said = IssuesSaidSchema.safeParse(ending.answer);
  if (!said.success) {
    const why = refusalOf(NO_ANSWER, said.error);
    const unread = asked.issues.map((issue) => leaveIssueNotKnown(issue, why));
    await recordAnswers(app, project, asked, ran, unread);
    return [why];
  }
  const open = new Set(listed.issues.map(({ number }) => number));
  const judged = await judgeAnswersOfIssues(app, project, asked, open, said.data);
  const { answers, again, problems } = await askAgainForRequestsTooLong(app, project, {
    ...round,
    ran,
    judged,
  });
  const dropped = await recordAnswers(app, project, asked, ran, answers, again);
  return [...dropped, ...problems, ...(await tellIssuesThatAwaitEachOther(app, project, open))];
}

function describeListCutShort({ issues, isWhole }: OpenIssuesListed): string[] {
  if (isWhole) return [];
  return [
    `The project has more open issues than boros lists: ${countWithNoun(issues.length, "issue")} can be read, and the newer ones wait until some of these are closed.`,
  ];
}

async function takeReadingOfIssues(
  app: ReaderOfIssues,
  project: ProjectConfig,
  perDay: number,
): Promise<ReadingOfIssues> {
  if (await isProjectHeldBack(app, project)) return { problems: [] };
  const looks = await readLooksOfProject(app, project);
  const now = app.clock.now();
  const putOff = findReadingPutOff(looks, now);
  if (putOff !== undefined) return { problems: [`The open issues were not read. ${putOff.why}`] };
  const underWay = findRoundUnderWay(looks);
  const most = Math.min(MAX_ISSUES_OF_A_RUN, perDay - countIssuesReadInLastDay(looks, now));
  if (underWay === undefined && most <= 0) return { problems: [] };
  if ((await readDisk(app)).kind === "short") return { problems: [] };
  const listed = await app.openIssues.listOpenIssues(project);
  await recordIssuesClosed(app, project, looks, listed);
  const cutShort = describeListCutShort(listed);
  const round =
    underWay === undefined
      ? await openRoundOfIssuesDue(app, project, looks, listed, most)
      : await goOnWithRound(app, project, underWay, listed);
  if (round === undefined) return { problems: cutShort };
  const problems = [...cutShort, ...(await askAboutRound(app, project, round))];
  await recordIssuesClosed(app, project, await readLooksOfProject(app, project), listed);
  return { problems };
}

export async function readOpenIssues(app: ReaderOfIssues, project: ProjectConfig): Promise<ReadingOfIssues> {
  const read = project.issues?.read;
  if (read === undefined) return { problems: [] };
  try {
    return await takeReadingOfIssues(app, project, read.perDay);
  } catch (failure) {
    if (failure instanceof WaitGivenUp) throw failure;
    return { problems: [`The open issues were not read. ${clip(saidBy(failure))}`] };
  }
}
