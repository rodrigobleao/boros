import type { StreamId } from "@boros/kernel";
import { clipTo, cutAgentWordsWithoutKeys } from "../agent/ask-runtime.ts";
import type { FindingOfReading, Mended, ProposalOfFinding } from "../reports/reading.ts";
import type { Signal } from "../reports/signal.ts";
import { MIN_QUOTE_CHARS, oneLine } from "../shared/text.ts";
import {
  type FindingAnswer,
  MAX_FINDINGS_OF_READING,
  type MendedAnswer,
  type ReadingAnswer,
} from "./reading-answer.ts";
import type { NumberedSignals } from "./reading-brief.ts";
import type { HistoryTold } from "./reading-histories.ts";

export const MAX_TEXT_OF_FINDING_CHARS = 1_000;
export const MAX_COMMIT_NAMED_CHARS = 64;
const MAX_FINDING_NAMED_CHARS = 120;

export type ToldToReader = {
  readonly signals: NumberedSignals;
  readonly histories: readonly HistoryTold[];
  readonly lately: readonly StreamId[];
};

export type JudgedAnswer = {
  readonly findings: FindingOfReading[];
  readonly unexplained: Signal[];
  readonly problems: string[];
};

type Judgement =
  | { readonly kind: "holds"; readonly finding: FindingOfReading }
  | { readonly kind: "dropped"; readonly why: string };

const cutTextOfFinding = (text: string): string => cutAgentWordsWithoutKeys(text, MAX_TEXT_OF_FINDING_CHARS);

function pickSignals(signals: NumberedSignals, numbers: readonly string[]): Signal[] {
  return [...signals].filter(([number]) => numbers.includes(number)).map(([, signal]) => signal);
}

function whyQuoteDoesNotCount(
  quoted: string,
  histories: readonly HistoryTold[],
  streams: readonly StreamId[],
): string | undefined {
  const quote = oneLine(quoted);
  if (quote.length < MIN_QUOTE_CHARS) return `its quote is shorter than ${MIN_QUOTE_CHARS} characters`;
  const isThere = histories.some(
    ({ stream, text }) => streams.includes(stream) && oneLine(text).includes(quote),
  );
  return isThere ? undefined : "its quote is not in the history of a stream that its signals name";
}

function keepMendThatIsThere(mended: MendedAnswer, lately: readonly StreamId[]): Mended {
  switch (mended.kind) {
    case "none":
      return mended;
    case "commit":
      return { kind: "commit", commit: clipTo(mended.commit, MAX_COMMIT_NAMED_CHARS) };
    case "stream": {
      const stream = lately.find((name) => name === mended.stream);
      return stream === undefined ? { kind: "none" } : { kind: "stream", stream };
    }
  }
}

function keepProposalOfUnmended(
  mended: Mended,
  proposal: ProposalOfFinding | undefined,
): Pick<FindingOfReading, "proposal"> {
  if (mended.kind !== "none" || proposal === undefined) return {};
  const { change, size, number } = proposal;
  return { proposal: { change: cutTextOfFinding(change), size, number: cutTextOfFinding(number) } };
}

function judgeFinding(answer: FindingAnswer, { signals, histories, lately }: ToldToReader): Judgement {
  const restsOn = pickSignals(signals, answer.signals);
  if (restsOn.length === 0) return { kind: "dropped", why: "it names no signal that was told" };
  const streams = [...new Set(restsOn.flatMap((signal) => signal.streams.named))];
  const why = whyQuoteDoesNotCount(answer.quote, histories, streams);
  if (why !== undefined) return { kind: "dropped", why };
  const mended = keepMendThatIsThere(answer.mended, lately);
  const finding: FindingOfReading = {
    streams,
    signals: restsOn,
    happened: cutTextOfFinding(answer.happened),
    quote: cutTextOfFinding(answer.quote),
    cause: cutTextOfFinding(answer.cause),
    certainty: answer.certainty,
    belongsTo: answer.belongsTo,
    mended,
    ...keepProposalOfUnmended(mended, answer.proposal),
    mayBeWrong: cutTextOfFinding(answer.mayBeWrong),
  };
  return { kind: "holds", finding };
}

export function judgeReadingAnswer(answer: ReadingAnswer, told: ToldToReader): JudgedAnswer {
  const findings: FindingOfReading[] = [];
  const problems: string[] = [];
  for (const each of answer.findings) {
    const said = JSON.stringify(clipTo(oneLine(each.happened), MAX_FINDING_NAMED_CHARS));
    const judgement = judgeFinding(each, told);
    switch (judgement.kind) {
      case "dropped":
        problems.push(`The finding ${said} was dropped: ${judgement.why}.`);
        break;
      case "holds":
        if (findings.length < MAX_FINDINGS_OF_READING) findings.push(judgement.finding);
        else
          problems.push(
            `The finding ${said} was left out: a reading keeps ${MAX_FINDINGS_OF_READING} at most.`,
          );
        break;
    }
  }
  return { findings, unexplained: pickSignals(told.signals, answer.unexplained), problems };
}
