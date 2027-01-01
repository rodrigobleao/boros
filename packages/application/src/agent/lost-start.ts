import {
  EndingOfLostStartSchema,
  InstantSchema,
  MAX_LOST_OUTPUT_END_CHARS,
  MS_PER_SECOND,
  type StreamCommand,
} from "@boros/kernel";
import { MAX_TROUBLE_CHARS } from "../log/troubles.ts";
import { dropPartOfKeyAtStart, replaceLinesThatHoldKeys } from "../shared/lines-that-hold-keys.ts";
import { durationShown, splitIntoVisibleLines, writeInstantAsDate } from "../shared/text.ts";

type RecordOfLostStart = Extract<StreamCommand, { type: "RecordWorkStartLost" }>;

export type LostStartOfWork = Omit<RecordOfLostStart, "type" | "work" | "effect">;

export type LostStartKeptByJob = {
  readonly ending: LostStartOfWork["ending"];
  readonly lastAliveAtMs?: number | undefined;
  readonly ranForMs?: number | undefined;
  readonly outputEnd?: string | undefined;
};

const HEADING_OF_PRINTED_END = " The end of what it printed: ";

const EndingAsLogTakesItSchema = EndingOfLostStartSchema.catch({ kind: "not_known" });

function hideKeysInOutputEnd(outputEnd: string, isCutAtStart: boolean): string {
  const printed = isCutAtStart ? dropPartOfKeyAtStart(outputEnd) : outputEnd;
  return replaceLinesThatHoldKeys(printed).slice(-MAX_LOST_OUTPUT_END_CHARS);
}

export function takeLostStartFromJob(
  { ending, lastAliveAtMs = 0, ranForMs = 0, outputEnd = "" }: LostStartKeptByJob,
  isOutputCutAtStart: boolean,
): LostStartOfWork {
  const printed = hideKeysInOutputEnd(outputEnd, isOutputCutAtStart);
  return {
    ending: EndingAsLogTakesItSchema.parse(ending),
    ...(lastAliveAtMs > 0 ? { lastAliveAt: InstantSchema.parse(lastAliveAtMs) } : {}),
    ...(ranForMs > 0 ? { ranForMs } : {}),
    ...(printed === "" ? {} : { outputEnd: printed }),
  };
}

function describeEndingOfProcess(ending: LostStartOfWork["ending"]): string {
  switch (ending.kind) {
    case "exit_code":
      return `its process ended with the exit code ${ending.exitCode}`;
    case "signal":
      return `its process was ended by the signal ${ending.signal}`;
    case "ended_by_boros":
      return "boros ended its process";
    case "not_known":
      return "boros does not know how its process ended";
  }
}

function describeTimeRun(ranForMs: number): string {
  return ranForMs < MS_PER_SECOND ? "less than 1s" : durationShown(ranForMs);
}

function describeHowLostStartEnded({ ending, lastAliveAt, ranForMs }: LostStartOfWork): string {
  const facts = [describeEndingOfProcess(ending)];
  if (lastAliveAt !== undefined) facts.push(`last alive at ${writeInstantAsDate(lastAliveAt)}`);
  if (ranForMs !== undefined) facts.push(`had run for ${describeTimeRun(ranForMs)}`);
  return facts.join(", ");
}

function showPrintedEndOnOneLine({ outputEnd = "" }: LostStartOfWork): string {
  return splitIntoVisibleLines(outputEnd).join(" ");
}

export function describeLostStartInFull(lost: LostStartOfWork): string {
  const printed = showPrintedEndOnOneLine(lost);
  const how = describeHowLostStartEnded(lost);
  return printed === "" ? how : `${how}, the end of what it printed: ${printed}`;
}

function addPrintedEndThatFitsTrouble(facts: string, lost: LostStartOfWork): string {
  const printed = showPrintedEndOnOneLine(lost);
  const room = MAX_TROUBLE_CHARS - facts.length - HEADING_OF_PRINTED_END.length;
  return printed === "" || room <= 0 ? facts : `${facts}${HEADING_OF_PRINTED_END}${printed.slice(-room)}`;
}

type WordsForLoss = { readonly howItEnded: string; readonly withWhatItPrinted: string };

export function describeLossInFolder(
  what: string,
  folder: string,
  lost: LostStartOfWork | undefined,
): WordsForLoss {
  const itsFolder = `Its folder is ${folder}.`;
  if (lost === undefined) {
    const nothingKnown = `${what}. ${itsFolder}`;
    return { howItEnded: nothingKnown, withWhatItPrinted: nothingKnown };
  }
  const howItEnded = `${what}: ${describeHowLostStartEnded(lost)}. ${itsFolder}`;
  return { howItEnded, withWhatItPrinted: addPrintedEndThatFitsTrouble(howItEnded, lost) };
}
