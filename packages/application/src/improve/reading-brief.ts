import { clipTo } from "../agent/ask-runtime.ts";
import type { Days, Signal, SignalsLeftOut } from "../readings/signal.ts";
import type { StreamsTold } from "../rounds/streams-told.ts";
import { describeHowToReadTrunk } from "../rounds/trunk-told.ts";
import { writeInstantAsDate } from "../shared/text.ts";
import { MAX_FINDINGS_OF_READING } from "./reading-answer.ts";
import { describeHistories, type HistoriesTold } from "./reading-histories.ts";

export const MAX_SIGNAL_TOLD_CHARS = 2_000;

export type NumberedSignals = ReadonlyMap<string, Signal>;

export type ReadingBriefInput = {
  readonly days: Days;
  readonly signals: NumberedSignals;
  readonly signalsLeftOut: readonly SignalsLeftOut[];
  readonly histories: HistoriesTold;
  readonly lately: StreamsTold;
  readonly trunk: string;
  readonly guidance: string;
};

const FRAME =
  "You read how the work on this project went, for its owner. A program found the signals below in the log of that work: say what is behind them. You may read and run anything here, and change nothing.";

const HOW_TO_ANSWER = `Answer with ${MAX_FINDINGS_OF_READING} findings at most, the ones that matter most to the owner, and with the numbers of the signals that you could not explain. A signal that you cannot explain is better said so than guessed at.`;

const HISTORIES = "The history of each stream that the signals name, in their order.";

export function numberSignals(signals: readonly Signal[]): NumberedSignals {
  return new Map(signals.map((signal, index) => [`S${index + 1}`, signal]));
}

function describeSignal([number, signal]: readonly [string, Signal]): string {
  const fields = "at" in signal ? { ...signal, at: writeInstantAsDate(signal.at) } : signal;
  return clipTo(`${number}: ${JSON.stringify(fields)}`, MAX_SIGNAL_TOLD_CHARS);
}

export function describeSignals({ days, signals, signalsLeftOut }: ReadingBriefInput): string {
  const { since, until } = days;
  return [
    `The signals of the days from ${writeInstantAsDate(since)} to ${writeInstantAsDate(until)}, each after its number. Costs are in millionths of a dollar and times in milliseconds:`,
    ...[...signals].map(describeSignal),
    ...signalsLeftOut.map(({ kind, count }) => `${count} more of the kind ${kind} left out.`),
  ].join("\n");
}

export function writeReadingBrief(input: ReadingBriefInput): string {
  const { histories, lately, trunk, guidance } = input;
  return [
    FRAME,
    `${describeHowToReadTrunk(trunk)} \`git log ${trunk}\` tells what entered it and when.`,
    describeSignals(input),
    describeHistories(HISTORIES, histories),
    lately.text,
    guidance.trim(),
    HOW_TO_ANSWER,
  ].join("\n\n");
}
