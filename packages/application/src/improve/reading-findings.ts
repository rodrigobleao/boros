import type { StreamId } from "@boros/kernel";
import { clipTo, cutAgentWordsWithoutKeys } from "../agent/ask-runtime.ts";
import type { FindingOfReading, Mended, ProposalOfFinding } from "../readings/reading.ts";
import type { Signal } from "../readings/signal.ts";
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

export type StreamsToldToReader = {
  readonly histories: readonly HistoryTold[];
  readonly lately: readonly StreamId[];
};

export type ToldToReader = StreamsToldToReader & { readonly signals: NumberedSignals };

export type JudgedAnswer = {
  readonly findings: FindingOfReading[];
  readonly unexplained: Signal[];
  readonly problems: string[];
};

export type Judgement<Finding> =
  { readonly kind: "holds"; readonly finding: Finding } | { readonly kind: "dropped"; readonly why: string };

export type WordsOfFinding = Omit<FindingOfReading, "signals">;

type StreamsOfFinding = { readonly streams: readonly StreamId[]; readonly calledInRefusal: string };

const cutTextOfFinding = (text: string): string => cutAgentWordsWithoutKeys(text, MAX_TEXT_OF_FINDING_CHARS);

function pickSignals(signals: NumberedSignals, numbers: readonly string[]): Signal[] {
  return [...signals].filter(([number]) => numbers.includes(number)).map(([, signal]) => signal);
}

function whyQuoteDoesNotCount(
  quoted: string,
  histories: readonly HistoryTold[],
  { streams, calledInRefusal }: StreamsOfFinding,
): string | undefined {
  const quote = oneLine(quoted);
  if (quote.length < MIN_QUOTE_CHARS) return `its quote is shorter than ${MIN_QUOTE_CHARS} characters`;
  const isThere = histories.some(
    ({ stream, text }) => streams.includes(stream) && oneLine(text).includes(quote),
  );
  return isThere ? undefined : `its quote is not in the history of ${calledInRefusal}`;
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

export function judgeWordsOfFinding(
  answer: Omit<FindingAnswer, "signals">,
  restsOn: StreamsOfFinding,
  { histories, lately }: StreamsToldToReader,
): Judgement<WordsOfFinding> {
  const why = whyQuoteDoesNotCount(answer.quote, histories, restsOn);
  if (why !== undefined) return { kind: "dropped", why };
  const mended = keepMendThatIsThere(answer.mended, lately);
  const finding: WordsOfFinding = {
    streams: [...restsOn.streams],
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

function judgeFindingOfSignals(answer: FindingAnswer, told: ToldToReader): Judgement<FindingOfReading> {
  const signals = pickSignals(told.signals, answer.signals);
  if (signals.length === 0) return { kind: "dropped", why: "it names no signal that was told" };
  const streams = [...new Set(signals.flatMap((signal) => signal.streams.named))];
  const restsOn = { streams, calledInRefusal: "a stream that its signals name" };
  const judgement = judgeWordsOfFinding(answer, restsOn, told);
  if (judgement.kind === "dropped") return judgement;
  return { kind: "holds", finding: { ...judgement.finding, signals } };
}

export function keepFindingsThatHold<Answer extends Pick<FindingAnswer, "happened">, Finding>(
  answers: readonly Answer[],
  judgeFinding: (answer: Answer) => Judgement<Finding>,
  mostFindings: number,
): { readonly findings: Finding[]; readonly problems: string[] } {
  const findings: Finding[] = [];
  const problems: string[] = [];
  for (const each of answers) {
    const said = JSON.stringify(clipTo(oneLine(each.happened), MAX_FINDING_NAMED_CHARS));
    const judgement = judgeFinding(each);
    switch (judgement.kind) {
      case "dropped":
        problems.push(`The finding ${said} was dropped: ${judgement.why}.`);
        break;
      case "holds":
        if (findings.length < mostFindings) findings.push(judgement.finding);
        else problems.push(`The finding ${said} was left out: a reading keeps ${mostFindings} at most.`);
        break;
    }
  }
  return { findings, problems };
}

export function judgeReadingAnswer(answer: ReadingAnswer, told: ToldToReader): JudgedAnswer {
  const kept = keepFindingsThatHold(
    answer.findings,
    (finding) => judgeFindingOfSignals(finding, told),
    MAX_FINDINGS_OF_READING,
  );
  return { ...kept, unexplained: pickSignals(told.signals, answer.unexplained) };
}
