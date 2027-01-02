import { clip } from "../agent/ask-runtime.ts";
import { saidBy } from "../log/troubles.ts";
import type { Application, StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { FindingOfWeek } from "../readings/week-reading.ts";
import { replaceLinesThatHoldKeys } from "../shared/lines-that-hold-keys.ts";
import { withoutTerminalSequences } from "../shared/text.ts";
import { whatQuestionNames } from "./names-in-question.ts";
import { gatherNamesOfProject, type NamesOfProject } from "./names-of-project.ts";
import { MAX_QUESTION_CHARS, MAX_QUESTIONS_OF_WEEK } from "./week-answer.ts";

const LINE_END = /[\r\n\u2028\u2029]/;
const DROPPED = "A question on how others solve the same was dropped, and its finding stands:";
const NAMES_NOT_READ =
  "No question on how others solve the same is asked, and the findings stand: the names that one may not hold could not be read.";

export type QuestionsJudged = {
  readonly findings: readonly FindingOfWeek[];
  readonly problems: readonly string[];
};

export function whyQuestionMayNotLeave(question: string, names: NamesOfProject): string | undefined {
  if (LINE_END.test(question)) return "it is not on one line";
  if (question.length > MAX_QUESTION_CHARS) return `it is longer than ${MAX_QUESTION_CHARS} characters`;
  if (replaceLinesThatHoldKeys(question) !== question) return "it holds a key";
  const named = whatQuestionNames(question, names);
  return named && `it holds ${named}`;
}

function leaveOutQuestion({ question: _notAsked, ...finding }: FindingOfWeek): FindingOfWeek {
  return finding;
}

function keepFirstQuestionsThatMayLeave(
  findings: readonly FindingOfWeek[],
  names: NamesOfProject,
): QuestionsJudged {
  const problems: string[] = [];
  let kept = 0;
  const judged = findings.map((finding) => {
    if (finding.question === undefined) return finding;
    const why =
      kept === MAX_QUESTIONS_OF_WEEK
        ? `a reading asks ${MAX_QUESTIONS_OF_WEEK} at most`
        : whyQuestionMayNotLeave(finding.question, names);
    if (why === undefined) {
      kept += 1;
      return finding;
    }
    problems.push(`${DROPPED} ${why}.`);
    return leaveOutQuestion(finding);
  });
  return { findings: judged, problems };
}

export async function judgeQuestionsOfWeek(
  app: Pick<Application, "store" | "workspaces">,
  project: ProjectConfig,
  histories: readonly (readonly StoredEvent[])[],
  given: readonly FindingOfWeek[],
): Promise<QuestionsJudged> {
  const findings = given.map((finding) => {
    if (finding.question === undefined) return finding;
    const question = finding.question.split(LINE_END).map(withoutTerminalSequences).join("\n").trim();
    return question === "" ? leaveOutQuestion(finding) : { ...finding, question };
  });
  if (findings.every(({ question }) => question === undefined)) return { findings, problems: [] };
  try {
    return keepFirstQuestionsThatMayLeave(findings, await gatherNamesOfProject(app, project, histories));
  } catch (failure) {
    const why = clip(saidBy(failure));
    return { findings: findings.map(leaveOutQuestion), problems: [`${NAMES_NOT_READ} ${why}`] };
  }
}
