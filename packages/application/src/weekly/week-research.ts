import { FIRST_ATTEMPT, FIRST_STEP, type Instant, MS_PER_MINUTE, proposeRoutingOf } from "@boros/kernel";
import { clip, isolationFor, limitsOf, startRunAndTellOpening } from "../agent/ask-runtime.ts";
import { fitResearchAnswer, RESEARCH_JSON_SCHEMA, type ResearchFinding } from "../agent/research-answer.ts";
import type { EffectRef, RunLimits, RunReport, RunRequest } from "../agent/run-contract.ts";
import { isQuoteInAnsweredFetch } from "../agent/run-fetches.ts";
import type { ReaderOfProjects } from "../improve/daily-reading.ts";
import { readDisk } from "../installation/disk.ts";
import type { ProjectConfig } from "../project/project.ts";
import { type Look, listWeekReadingsOfLooks } from "../reports/look.ts";
import type { ResearchOfWeek, WordsOfPageKept } from "../reports/week-research.ts";
import { nameRunOfRound, readLooksOfProject, recordRunOfLook } from "../rounds/rounds-of-asking.ts";
import { replaceLinesThatHoldKeys } from "../shared/lines-that-hold-keys.ts";
import { countWithNoun, oneLine, withoutTerminalSequences } from "../shared/text.ts";

export const RESEARCH_OF_WEEK_TIMEOUT_MS = 10 * MS_PER_MINUTE;
export const MAX_PAGES_OF_QUESTION = 3;

const ROUND_OF_RESEARCH = "week-research";
const NOT_LOOKED_UP =
  "How others solve what the week found was not looked up, and the reading is shown without it.";

const { findings: FINDINGS_JSON_SCHEMA } = RESEARCH_JSON_SCHEMA.properties;

export const RESEARCH_OF_WEEK_JSON_SCHEMA = {
  ...RESEARCH_JSON_SCHEMA,
  properties: {
    findings: {
      ...FINDINGS_JSON_SCHEMA,
      description: `What the pages that you fetched say of the questions, one finding for each claim, ${MAX_PAGES_OF_QUESTION} at most for each question, the one that answers it best first. Empty when no page answers`,
      items: {
        ...FINDINGS_JSON_SCHEMA.items,
        properties: {
          question: { type: "integer", description: "The number of the question that it answers" },
          ...FINDINGS_JSON_SCHEMA.items.properties,
        },
        required: ["question", ...FINDINGS_JSON_SCHEMA.items.required],
      },
    },
  },
} as const;

type WeekToResearch = { readonly until: Instant; readonly questions: readonly string[] };

type Researched = { readonly research: ResearchOfWeek; readonly problems: readonly string[] };

function nameRunOfResearch(project: ProjectConfig, until: Instant): EffectRef {
  return nameRunOfRound(project, `${ROUND_OF_RESEARCH}-${until}`, FIRST_ATTEMPT);
}

function listWeeksToResearch(looks: readonly Look[], project: ProjectConfig): WeekToResearch[] {
  const recorded = new Set(looks.map(({ run }) => run));
  return listWeekReadingsOfLooks(looks).flatMap((week) => {
    if (week.kind === "quiet" || recorded.has(nameRunOfResearch(project, week.until).id)) return [];
    const questions = [...new Set(week.findings.flatMap(({ question }) => question ?? []))];
    return questions.length === 0 ? [] : [{ until: week.until, questions }];
  });
}

function limitResearch(app: Pick<ReaderOfProjects, "policy">): RunLimits {
  const { costUsd, timeoutMs } = limitsOf(app);
  return { costUsd, timeoutMs: Math.min(timeoutMs, RESEARCH_OF_WEEK_TIMEOUT_MS) };
}

function buildRequestOfResearch(
  app: ReaderOfProjects,
  project: ProjectConfig,
  run: EffectRef,
  questions: readonly string[],
): RunRequest {
  const instructions = questions.map((question, index) => `${index + 1}. ${question}`).join("\n");
  return {
    run,
    purpose: "research",
    workspace: { stream: run.stream, path: project.repository },
    step: FIRST_STEP,
    attempt: FIRST_ATTEMPT,
    route: proposeRoutingOf(app.policy).own,
    instructions,
    brief: { opening: `${app.skills.research.trim()}\n\nThe questions:\n\n${instructions}` },
    limits: limitResearch(app),
    isolation: isolationFor(app, project),
    environment: {},
    access: "web",
    answer: RESEARCH_OF_WEEK_JSON_SCHEMA,
  };
}

function cleanWordsFromPage(words: string): string {
  return replaceLinesThatHoldKeys(withoutTerminalSequences(oneLine(words)));
}

function keepWordsOfPage({ claim, quote, address }: ResearchFinding, question: string): WordsOfPageKept {
  return {
    question,
    claim: cleanWordsFromPage(claim),
    quote: cleanWordsFromPage(quote),
    address: withoutTerminalSequences(address),
  };
}

function tellFailedResearch(until: Instant, said: string): Researched {
  const why = clip(cleanWordsFromPage(said));
  return { research: { kind: "failed", until, why }, problems: [`${NOT_LOOKED_UP} ${why}`] };
}

function judgeResearch(
  { ending, fetched = [] }: RunReport,
  { until, questions }: WeekToResearch,
): Researched {
  if (ending.kind !== "answered") return tellFailedResearch(until, ending.why);
  const answer = fitResearchAnswer(ending.answer);
  if (answer.kind === "refused") return tellFailedResearch(until, answer.why);
  const shown = answer.findings.filter((finding) => isQuoteInAnsweredFetch(finding, fetched));
  const pages = questions.flatMap((question, index) =>
    shown
      .filter((finding) => finding.question === index + 1)
      .slice(0, MAX_PAGES_OF_QUESTION)
      .map((finding) => keepWordsOfPage(finding, question)),
  );
  const leftOut = answer.findings.length - shown.length;
  const told = `${countWithNoun(leftOut, "answer")} on how others solve what the week found left out: the page was not fetched, or does not hold the words that were quoted.`;
  return { research: { kind: "answered", until, pages }, problems: leftOut === 0 ? [] : [told] };
}

async function researchWeek(
  app: ReaderOfProjects,
  project: ProjectConfig,
  week: WeekToResearch,
): Promise<readonly string[]> {
  const run = nameRunOfResearch(project, week.until);
  const earlier = await app.runtime.resume(run);
  const report =
    earlier ?? (await startRunAndTellOpening(app, buildRequestOfResearch(app, project, run, week.questions)));
  const { research, problems } = judgeResearch(report, week);
  await app.store.transaction((tx) =>
    recordRunOfLook(app, tx, project, { run, report }, { opened: [], research }),
  );
  return problems;
}

export async function researchQuestionsOfWeeks(
  app: ReaderOfProjects,
  project: ProjectConfig,
): Promise<{ readonly problems: readonly string[] }> {
  const weeks = listWeeksToResearch(await readLooksOfProject(app, project), project);
  if (weeks.length === 0 || (await readDisk(app)).kind === "short") return { problems: [] };
  const problems: string[] = [];
  for (const week of weeks) problems.push(...(await researchWeek(app, project, week)));
  return { problems };
}
