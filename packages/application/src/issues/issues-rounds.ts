import { type CommitId, type Instant, MS_PER_DAY, StreamIdSchema } from "@boros/kernel";
import { isProposing, PROPOSING } from "../agent/work.ts";
import type { Application } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { IssueRead, IssuesAsked, IssuesReading } from "../reports/issue-answer.ts";
import type { Look } from "../reports/look.ts";

export type AnswerOfIssue = IssueRead & { readonly commit: CommitId; readonly readAt: Instant };
export type AnswersOfIssues = ReadonlyMap<number, AnswerOfIssue>;
export type IssuesPutOff = Extract<IssuesReading, { readonly kind: "put_off" }>;

const ROUND_OF_ISSUES = "issues-";

export function nameRoundOfIssues(now: Instant): string {
  return `${ROUND_OF_ISSUES}${now}`;
}

export function isRunOfIssues(run: string): boolean {
  return run.startsWith(`${PROPOSING}${ROUND_OF_ISSUES}`);
}

async function listReadingsUnderWay(
  app: Pick<Application, "underWay">,
  { id }: ProjectConfig,
): Promise<string[]> {
  const ofRounds = StreamIdSchema.parse(id);
  const runs = (await app.underWay.list()).filter(({ ref }) => ref.stream === ofRounds && isProposing(ref));
  return runs.map(({ ref }) => ref.id);
}

export async function isReadingOfIssuesUnderWay(
  app: Pick<Application, "underWay">,
  project: ProjectConfig,
): Promise<boolean> {
  return (await listReadingsUnderWay(app, project)).some(isRunOfIssues);
}

export async function isDailyReadingUnderWay(
  app: Pick<Application, "underWay">,
  project: ProjectConfig,
): Promise<boolean> {
  return (await listReadingsUnderWay(app, project)).some((run) => !isRunOfIssues(run));
}

function listReadingsOfIssues(looks: readonly Look[]): IssuesReading[] {
  return looks.flatMap(({ issues }) => issues ?? []);
}

export function listNewestAnswersOfIssues(looks: readonly Look[]): AnswersOfIssues {
  const answers = new Map<number, AnswerOfIssue>();
  for (const { issues, recordedAt } of looks) {
    if (issues?.kind === "read") {
      const { commit } = issues;
      for (const read of issues.issues) answers.set(read.number, { ...read, commit, readAt: recordedAt });
    }
    if (issues?.kind === "unchanged") {
      for (const { number, changedAt } of issues.issues) {
        const last = answers.get(number);
        if (last !== undefined) answers.set(number, { ...last, changedAt });
      }
    }
  }
  return answers;
}

export function countIssuesReadInLastDay(looks: readonly Look[], now: Instant): number {
  const lately = looks.filter(({ recordedAt }) => recordedAt > now - MS_PER_DAY);
  return listReadingsOfIssues(lately)
    .map((reading) => (reading.kind === "read" ? reading.issues.length : 0))
    .reduce((total, count) => total + count, 0);
}

function isEndOfRound({ run, ending, issues }: Look, round: string): boolean {
  if (issues?.kind === "read" || issues?.kind === "put_off") return issues.round === round;
  if (issues !== undefined) return false;
  // why: a newer boros may have written what this one cannot read, and the round would never end; held by "ends a round whose answer a newer boros wrote in a form of its own, and reads its issues again"
  return ending === "answered" && run.startsWith(`${PROPOSING}${round}-`);
}

export function findRoundUnderWay(looks: readonly Look[]): IssuesAsked | undefined {
  const asked = listReadingsOfIssues(looks).findLast((reading) => reading.kind === "asked");
  if (asked === undefined) return undefined;
  return looks.some((look) => isEndOfRound(look, asked.round)) ? undefined : asked;
}

export function findReadingPutOff(looks: readonly Look[], now: Instant): IssuesPutOff | undefined {
  const last = listReadingsOfIssues(looks).at(-1);
  return last?.kind === "put_off" && last.until > now ? last : undefined;
}

export function findIssuesThatAwaitEachOther(answers: AnswersOfIssues): (readonly [number, number])[] {
  const waiting = [...answers.values()].flatMap(({ number, answer }) =>
    answer.kind === "worth_doing" ? [{ number, comesAfter: answer.comesAfter }] : [],
  );
  return waiting.flatMap((one, place) =>
    waiting
      .slice(place + 1)
      .filter((other) => one.comesAfter.includes(other.number) && other.comesAfter.includes(one.number))
      .map((other) => [one.number, other.number] as const),
  );
}
