import type { Instant } from "@boros/kernel";
import { readDisk } from "../installation/disk.ts";
import { isProjectHeldBack } from "../orders/what-holds-back.ts";
import type { Application, StoredEvent } from "../ports.ts";
import type { Improve } from "../project/improve.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { Reading } from "../readings/reading.ts";
import type { Days, SignalsLeftOut } from "../readings/signal.ts";
import { type Look, listReadingsOfLooks } from "../reports/look.ts";
import { findSignalsOfDays } from "../reports/signals.ts";
import {
  askReaderOfWork,
  hasRoundHadItsRuns,
  type QuestionOfRound,
  readLooksOfProject,
  recordLookWithoutRun,
  recordRunOfLook,
} from "../rounds/rounds-of-asking.ts";
import { streamsOf } from "../service/front.ts";
import { READING_JSON_SCHEMA, ReadingAnswerSchema } from "./reading-answer.ts";
import { describeSignals, type NumberedSignals, numberSignals, writeReadingBrief } from "./reading-brief.ts";
import { findDaysToRead, findLastHourOfReading } from "./reading-days.ts";
import { judgeReadingAnswer, type ToldToReader } from "./reading-findings.ts";
import { tellHistoriesOfStreams } from "./reading-histories.ts";
import { tellStreamsOfLately } from "./reading-mends.ts";
import { leaveOutKnownSignals, type SignalsToRead } from "./reading-signals.ts";

export type DailyReading = { readonly problems: readonly string[] };

const NOTHING_WENT_WRONG: DailyReading = { problems: [] };

export type ReaderOfProjects = Pick<
  Application,
  "store" | "clock" | "policy" | "runtime" | "skills" | "isolation" | "knownPlaces" | "disk" | "troubles"
>;

type Histories = readonly (readonly StoredEvent[])[];

type DaysToAskAbout = {
  readonly days: Days;
  readonly histories: Histories;
  readonly found: SignalsToRead;
  readonly signalsLeftOut: readonly SignalsLeftOut[];
};

export async function readHistoriesUpTo(
  app: Pick<Application, "store" | "troubles">,
  project: ProjectConfig,
  until: Instant,
): Promise<Histories> {
  const streams = await streamsOf(app, project);
  return streams.map(({ history }) => history.filter(({ meta }) => meta.occurredAt <= until));
}

const nameRoundOfDays = (until: Instant): string => `${until}`;

type Asked = { readonly question: QuestionOfRound; readonly told: ToldToReader };

function writeQuestion(
  app: ReaderOfProjects,
  project: ProjectConfig,
  signals: NumberedSignals,
  { days, histories, signalsLeftOut }: DaysToAskAbout,
): Asked {
  const named = new Set([...signals.values()].flatMap(({ streams }) => streams.named));
  const ofSignals = tellHistoriesOfStreams(histories, named, days.since);
  const lately = tellStreamsOfLately(histories, days);
  const input = {
    days,
    signals,
    signalsLeftOut,
    histories: ofSignals,
    lately,
    trunk: project.trunk,
    guidance: app.skills.propose,
  };
  return {
    question: {
      round: nameRoundOfDays(days.until),
      instructions: describeSignals(input),
      opening: writeReadingBrief(input),
      answer: READING_JSON_SCHEMA,
    },
    told: { signals, histories: ofSignals.told, lately: lately.streams },
  };
}

async function askWhatIsBehind(
  app: ReaderOfProjects,
  project: ProjectConfig,
  asked: DaysToAskAbout,
): Promise<DailyReading> {
  const { days, found } = asked;
  const { question, told } = writeQuestion(app, project, numberSignals(found.unread), asked);
  const asking = { question, schema: ReadingAnswerSchema, notRead: "The days were not read." };
  const said = await askReaderOfWork(app, project, asking);
  if (said.kind === "not_read") return { problems: said.problems };
  const { ran, answer } = said;
  const { findings, unexplained, problems } = judgeReadingAnswer(answer, told);
  const signals = [...found.unread];
  const reading: Reading = { kind: "read", ...days, known: found.known, signals, findings, unexplained };
  await app.store.transaction((tx) => recordRunOfLook(app, tx, project, ran, { opened: [], reading }));
  return { problems };
}

export function isDailyReadingToCome(
  app: Pick<Application, "clock" | "policy">,
  looks: readonly Look[],
  improve: Improve,
): boolean {
  const until = findLastHourOfReading(app.clock.now(), improve);
  const isDue = findDaysToRead(listReadingsOfLooks(looks), until) !== undefined;
  return isDue && !hasRoundHadItsRuns(app, looks, nameRoundOfDays(until));
}

export async function takeDailyReading(app: ReaderOfProjects, project: ProjectConfig): Promise<DailyReading> {
  if (project.improve === undefined) return NOTHING_WENT_WRONG;
  const until = findLastHourOfReading(app.clock.now(), project.improve);
  const readings = listReadingsOfLooks(await readLooksOfProject(app, project));
  const days = findDaysToRead(readings, until);
  if (days === undefined || (await isProjectHeldBack(app, project))) return NOTHING_WENT_WRONG;
  const histories = await readHistoriesUpTo(app, project, until);
  const { signals, signalsLeftOut } = findSignalsOfDays(histories, days);
  const found = leaveOutKnownSignals(signals, readings, days, histories);
  if (found.unread.length === 0) {
    const reading: Reading = { kind: "quiet", ...days, known: found.known };
    await recordLookWithoutRun(app, project, `${days.until}-quiet`, { reading });
    return NOTHING_WENT_WRONG;
  }
  if ((await readDisk(app)).kind === "short") return NOTHING_WENT_WRONG;
  return askWhatIsBehind(app, project, { days, histories, found, signalsLeftOut });
}
