import type { Instant } from "@boros/kernel";
import { clip, refusalOf } from "../agent/ask-runtime.ts";
import { readDisk } from "../installation/disk.ts";
import { isProjectHeldBack } from "../orders/what-holds-back.ts";
import type { Application, StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { listReadingsOfLooks } from "../reports/look.ts";
import type { Reading } from "../reports/reading.ts";
import type { Days, SignalsLeftOut } from "../reports/signal.ts";
import { findSignalsOfDays } from "../reports/signals.ts";
import {
  askInRounds,
  type QuestionOfRound,
  readLooksOfProject,
  recordLookWithoutRun,
  recordRunOfLook,
  recordRunThatOpenedNothing,
} from "../rounds/rounds-of-asking.ts";
import { streamsOf } from "../service/front.ts";
import { READING_JSON_SCHEMA, ReadingAnswerSchema } from "./reading-answer.ts";
import { describeSignals, type NumberedSignals, numberSignals, writeReadingBrief } from "./reading-brief.ts";
import { findDaysToRead, findLastHourOfReading } from "./reading-days.ts";
import { judgeReadingAnswer, type ToldToReader } from "./reading-findings.ts";
import { tellHistoriesOfSignals } from "./reading-histories.ts";
import { tellStreamsOfLately } from "./reading-mends.ts";
import { leaveOutKnownSignals, type SignalsToRead } from "./reading-signals.ts";

const NO_ANSWER = "The reader ended without the findings that were asked.";

export type DailyReading = { readonly problems: readonly string[] };

const NOTHING_WENT_WRONG: DailyReading = { problems: [] };

type ReaderOfProjects = Pick<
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

async function readHistoriesUpTo(
  app: ReaderOfProjects,
  project: ProjectConfig,
  until: Instant,
): Promise<Histories> {
  const streams = await streamsOf(app, project);
  return streams.map(({ history }) => history.filter(({ meta }) => meta.occurredAt <= until));
}

type Asked = { readonly question: QuestionOfRound; readonly told: ToldToReader };

function writeQuestion(
  app: ReaderOfProjects,
  project: ProjectConfig,
  signals: NumberedSignals,
  { days, histories, signalsLeftOut }: DaysToAskAbout,
): Asked {
  const ofSignals = tellHistoriesOfSignals(histories, [...signals.values()], days.since);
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
      round: `${days.until}`,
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
  const ran = await askInRounds(app, project, question);
  const { ending } = ran.report;
  if (ending.kind !== "answered") {
    await recordRunThatOpenedNothing(app, project, ran);
    return { problems: [`The days were not read. ${clip(ending.why)}`] };
  }
  const answer = ReadingAnswerSchema.safeParse(ending.answer);
  if (!answer.success) {
    await recordRunThatOpenedNothing(app, project, ran);
    return { problems: [refusalOf(NO_ANSWER, answer.error)] };
  }
  const { findings, unexplained, problems } = judgeReadingAnswer(answer.data, told);
  const signals = [...found.unread];
  const reading: Reading = { kind: "read", ...days, known: found.known, signals, findings, unexplained };
  await app.store.transaction((tx) => recordRunOfLook(app, tx, project, ran, { opened: [], reading }));
  return { problems };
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
