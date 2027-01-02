import type { Instant } from "@boros/kernel";
import { clip } from "../agent/ask-runtime.ts";
import { WaitGivenUp } from "../agent/closing.ts";
import {
  type DailyReading,
  isDailyReadingToCome,
  type ReaderOfProjects,
  readHistoriesUpTo,
} from "../improve/daily-reading.ts";
import {
  findDaysToRead,
  findLastHourOfReading,
  type HourOfReading,
  type SpanOfReading,
} from "../improve/reading-days.ts";
import { readDisk } from "../installation/disk.ts";
import { saidBy } from "../log/troubles.ts";
import { isProjectHeldBack } from "../orders/what-holds-back.ts";
import type { Application, StoredEvent } from "../ports.ts";
import type { Improve } from "../project/improve.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { StreamOpened, WeekReading } from "../readings/week-reading.ts";
import { type Look, listReadingsOfLooks, listWeekReadingsOfLooks } from "../reports/look.ts";
import {
  askReaderOfWork,
  hasRoundHadItsRuns,
  isRunOfRound,
  type QuestionOfRound,
  readLooksOfProject,
  recordLookWithoutRun,
  recordRunOfLook,
} from "../rounds/rounds-of-asking.ts";
import { WEEK_JSON_SCHEMA, WeekAnswerSchema } from "./week-answer.ts";
import { describeWeekToRead, tellHistoriesOfChosen, writeWeekBrief } from "./week-brief.ts";
import { askForChecksOfWeek } from "./week-checks.ts";
import { chooseStreamsOfWeek, type StreamCompared, type StreamsChosen } from "./week-choice.ts";
import { listFindingsOfDays } from "./week-days.ts";
import { judgeWeekAnswer, type ToldOfWeek } from "./week-judgement.ts";
import { judgeQuestionsOfWeek } from "./week-questions.ts";
import { researchQuestionsOfWeeks } from "./week-research.ts";
import { tabulateWeek, type WeekTable } from "./week-table.ts";
import { tellStreamsOfWeek } from "./week-told.ts";

export const SPAN_OF_WEEKLY_READING: SpanOfReading = { firstDays: 7, mostDays: 14 };

const ROUND_OF_WEEK = "week";
const NOT_READ = "The week was not read.";
const RESEARCH_NOT_MADE = "How others solve what the week found was not looked up now.";
const NOT_ASKED_ABOUT_AGAIN = `${NOT_READ} Its runs ended without the findings that were asked, and nobody is asked again before the next weekly reading.`;

export type ReaderOfWeeks = ReaderOfProjects & Pick<Application, "checks" | "workspaces">;

type Taken = DailyReading;
type Weekly = NonNullable<Improve["weekly"]>;

const NOTHING_WENT_WRONG: Taken = { problems: [] };

const nameRoundOfWeek = (until: Instant): string => `${ROUND_OF_WEEK}-${until}`;

function findHourOfWeek({ at, zone }: Improve, weekly: Weekly): HourOfReading {
  return { at: weekly.at ?? at, zone, day: weekly.day };
}

type WeekToAskAbout = {
  readonly looks: readonly Look[];
  readonly histories: readonly (readonly StoredEvent[])[];
  readonly table: WeekTable;
  readonly chosen: StreamsChosen;
  readonly checksNamed: Weekly["checks"];
};

function writeQuestionOfWeek(
  app: ReaderOfProjects,
  project: ProjectConfig,
  { looks, histories, table, chosen }: WeekToAskAbout,
): { readonly question: QuestionOfRound; readonly told: ToldOfWeek } {
  const streams = tellStreamsOfWeek(chosen);
  const foundByDays = listFindingsOfDays(listReadingsOfLooks(looks), table.days);
  const ofChosen = tellHistoriesOfChosen(histories, chosen, table);
  const input = {
    table,
    streamsTold: streams.text,
    chosen,
    foundByDays,
    histories: ofChosen,
    trunk: project.trunk,
    guidance: app.skills.week,
  };
  return {
    question: {
      round: nameRoundOfWeek(table.days.until),
      instructions: describeWeekToRead(input),
      opening: writeWeekBrief(input),
      answer: WEEK_JSON_SCHEMA,
    },
    told: { table, foundByDays, histories: ofChosen.told, lately: streams.streams },
  };
}

function tellWhyChosen({ stream, timesTheMiddle, personActs }: StreamCompared): StreamOpened {
  return { stream, timesTheMiddle, personActs };
}

async function askAboutWeek(
  app: ReaderOfWeeks,
  project: ProjectConfig,
  week: WeekToAskAbout,
): Promise<Taken> {
  const { question, told } = writeQuestionOfWeek(app, project, week);
  const asking = { question, schema: WeekAnswerSchema, notRead: NOT_READ };
  const said = await askReaderOfWork(app, project, asking);
  if (said.kind === "not_read") return { problems: said.problems };
  const { table, chosen, histories, checksNamed } = week;
  const { problems, ...found } = judgeWeekAnswer(said.answer, told);
  const asked = await judgeQuestionsOfWeek(app, project, histories, found.findings);
  const reading: WeekReading = {
    kind: "read",
    ...table.days,
    ...(await askForChecksOfWeek(app, project, checksNamed, table.days)),
    streams: table.streams.length,
    wentWorst: chosen.wentWorst.map(tellWhyChosen),
    wentWell: chosen.wentWell.map(tellWhyChosen),
    ...found,
    findings: [...asked.findings],
  };
  await app.store.transaction((tx) =>
    recordRunOfLook(app, tx, project, said.ran, { opened: [], week: reading }),
  );
  return { problems: [...problems, ...asked.problems] };
}

async function readWeekThatIsDue(
  app: ReaderOfWeeks,
  project: ProjectConfig,
  improve: Improve,
  weekly: Weekly,
): Promise<Taken> {
  const until = findLastHourOfReading(app.clock.now(), findHourOfWeek(improve, weekly));
  const looks = await readLooksOfProject(app, project);
  const days = findDaysToRead(listWeekReadingsOfLooks(looks), until, SPAN_OF_WEEKLY_READING);
  if (days === undefined || isDailyReadingToCome(app, looks, improve)) return NOTHING_WENT_WRONG;
  // why: a week whose runs gave nothing stays due until the next one, and reading the whole log at every look until then costs for nothing; held by "reads no log of a stream again once its runs are spent"
  if (hasRoundHadItsRuns(app, looks, nameRoundOfWeek(until))) return { problems: [NOT_ASKED_ABOUT_AGAIN] };
  const histories = await readHistoriesUpTo(app, project, until);
  const table = tabulateWeek(histories, days);
  if (table.streams.length === 0) {
    const checked = await askForChecksOfWeek(app, project, weekly.checks, days);
    const week: WeekReading = { kind: "quiet", ...days, ...checked };
    await recordLookWithoutRun(app, project, `${nameRoundOfWeek(until)}-quiet`, { week });
    return NOTHING_WENT_WRONG;
  }
  if ((await readDisk(app)).kind === "short") return NOTHING_WENT_WRONG;
  const chosen = chooseStreamsOfWeek(table.streams);
  return askAboutWeek(app, project, { looks, histories, table, chosen, checksNamed: weekly.checks });
}

async function takeUnlessHeldBack(
  app: ReaderOfWeeks,
  project: ProjectConfig,
  notTaken: string,
  take: () => Promise<Taken>,
): Promise<Taken> {
  try {
    // why: an order to drain may come while the week is read, and no other run starts after it; held by "starts no research once an order came while the week was read, and does when it is lifted"
    return (await isProjectHeldBack(app, project)) ? NOTHING_WENT_WRONG : await take();
  } catch (failure) {
    if (failure instanceof WaitGivenUp) throw failure;
    return { problems: [`${notTaken} ${clip(saidBy(failure))}`] };
  }
}

export async function takeWeeklyReading(
  app: ReaderOfWeeks,
  project: ProjectConfig,
  improve: Improve,
  weekly: Weekly,
): Promise<Taken> {
  const read = await takeUnlessHeldBack(app, project, NOT_READ, () =>
    readWeekThatIsDue(app, project, improve, weekly),
  );
  const researched = await takeUnlessHeldBack(app, project, RESEARCH_NOT_MADE, () =>
    researchQuestionsOfWeeks(app, project),
  );
  return { problems: [...read.problems, ...researched.problems] };
}

export function isRunOfWeek(run: string): boolean {
  return isRunOfRound(run, ROUND_OF_WEEK);
}
