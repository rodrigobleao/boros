import { CommitIdSchema, type Instant, InstantSchema, RunUsageSchema } from "@boros/kernel";
import { z } from "zod";
import { clip } from "../agent/ask-runtime.ts";
import { saidBy } from "../log/troubles.ts";
import type { Application } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { type IssueAnswer, IssueAnswerSchema, SuggestionOfReaderSchema } from "../reports/issue-answer.ts";
import { type Look, looksCounted } from "../reports/look.ts";
import { type AnswersOfIssues, listNewestAnswersOfIssues } from "../reports/newest-answers-of-issues.ts";
import { readLooksOfProject } from "../rounds/rounds-of-asking.ts";
import type { OpenIssuesListed } from "../service/open-issues.ts";
import { startOfLastDays } from "../shared/last-days.ts";
import { findIssuesWithStandingAnswer } from "./issues-due.ts";
import { isRunOfIssues } from "./issues-rounds.ts";

export const DAYS_OF_READINGS_COUNTED = 7;

export const KINDS_OF_ISSUE_ANSWER_AS_SHOWN = [
  "needs_decision",
  "done",
  "same_as",
  "out_of_date",
  "partly_done",
  "too_large",
  "worth_doing",
  "not_known",
] as const satisfies readonly IssueAnswer["kind"][];

export const STATES_OF_ISSUE_ANSWER = ["stands", "waits", "not_compared"] as const;
type StateOfIssueAnswer = (typeof STATES_OF_ISSUE_ANSWER)[number];

const count = z.number().int().nonnegative();
const listedAtForge = { open: count, isWhole: z.boolean() };

const IssuesAtForgeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("not_asked") }),
  z.object({ kind: z.literal("not_read"), why: z.string() }),
  z.object({ kind: z.literal("not_compared"), ...listedAtForge, why: z.string() }),
  z.object({ kind: z.literal("compared"), ...listedAtForge, standing: count, waiting: count }),
]);
type IssuesAtForge = z.infer<typeof IssuesAtForgeSchema>;

export const IssueFoundSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  page: z.string().optional(),
  changedAt: InstantSchema,
  answer: IssueAnswerSchema,
  suggestion: SuggestionOfReaderSchema.optional(),
  commit: CommitIdSchema,
  readAt: InstantSchema,
  state: z.enum(STATES_OF_ISSUE_ANSWER),
});
export type IssueFound = z.infer<typeof IssueFoundSchema>;

export const IssuesFoundSchema = z.object({
  forge: IssuesAtForgeSchema,
  consumed: z.object({ days: count, runs: count, usage: RunUsageSchema }),
  issues: z.array(IssueFoundSchema),
});
export type IssuesFound = z.infer<typeof IssuesFoundSchema>;

type FinderOfIssues = Pick<Application, "store" | "clock" | "ids" | "openIssues" | "workspaces">;

type AnswersAtForge = {
  readonly forge: IssuesAtForge;
  readonly states: ReadonlyMap<number, StateOfIssueAnswer>;
};

function leaveNotCompared(numbers: Iterable<number>): AnswersAtForge["states"] {
  return new Map([...numbers].map((number) => [number, "not_compared"] as const));
}

async function compareListedWithAnswers(
  app: FinderOfIssues,
  project: ProjectConfig,
  { issues, isWhole }: OpenIssuesListed,
  answers: AnswersOfIssues,
  now: Instant,
): Promise<AnswersAtForge> {
  const open = issues.length;
  const numbers = issues.map(({ number }) => number);
  try {
    const standing = await findIssuesWithStandingAnswer(app, project, { issues, answers, now });
    const waiting = open - standing.size;
    return {
      forge: { kind: "compared", open, isWhole, standing: standing.size, waiting },
      states: new Map(numbers.map((number) => [number, standing.has(number) ? "stands" : "waits"])),
    };
  } catch (failure) {
    const forge = { kind: "not_compared", open, isWhole, why: clip(saidBy(failure)) } as const;
    return { forge, states: leaveNotCompared(numbers) };
  }
}

async function compareAnswersWithForge(
  app: FinderOfIssues,
  project: ProjectConfig,
  answers: AnswersOfIssues,
  now: Instant,
): Promise<AnswersAtForge> {
  const states = leaveNotCompared(answers.keys());
  if (project.issues?.read === undefined) return { forge: { kind: "not_asked" }, states };
  let listed: OpenIssuesListed;
  try {
    listed = await app.openIssues.listOpenIssues(project);
  } catch (failure) {
    return { forge: { kind: "not_read", why: clip(saidBy(failure)) }, states };
  }
  return compareListedWithAnswers(app, project, listed, answers, now);
}

function countWhatReadingsConsumed(looks: readonly Look[], now: Instant): IssuesFound["consumed"] {
  const since = startOfLastDays(now, DAYS_OF_READINGS_COUNTED);
  const isOfThoseDays = ({ run, recordedAt }: Look) => isRunOfIssues(run) && recordedAt >= since;
  const { runs, usage } = looksCounted(looks, isOfThoseDays);
  return { days: DAYS_OF_READINGS_COUNTED, runs, usage };
}

function orderAsShown(one: IssueFound, other: IssueFound): number {
  const placeOf = ({ answer }: IssueFound) => KINDS_OF_ISSUE_ANSWER_AS_SHOWN.indexOf(answer.kind);
  return placeOf(one) - placeOf(other) || one.number - other.number;
}

export async function tellWhatIssuesCameTo(
  app: FinderOfIssues,
  project: ProjectConfig,
): Promise<IssuesFound> {
  const now = app.clock.now();
  const looks = await readLooksOfProject(app, project);
  const answers = listNewestAnswersOfIssues(looks);
  const { forge, states } = await compareAnswersWithForge(app, project, answers, now);
  const issues = [...answers.values()].flatMap(({ digest: _digest, ...answer }): IssueFound[] => {
    const state = states.get(answer.number);
    return state === undefined ? [] : [{ ...answer, state }];
  });
  return { forge, consumed: countWhatReadingsConsumed(looks, now), issues: issues.sort(orderAsShown) };
}
