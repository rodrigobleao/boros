import {
  type Finding,
  IntentSchema,
  mostCharsOfEachText,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { clipTo } from "./ask-runtime.ts";
import { type DefectsInTrunk, sentenceInPlaceOfKeys } from "./defect-issue.ts";
import { writeFact } from "./evidence-fact.ts";
import { ownOpening, restingOn } from "./history.ts";
import { MAX_INTENT_CHARS } from "./interview-answer.ts";
import type { StoredEvent } from "./ports.ts";
import { countWithNoun, fitNameOfStream, oneLine, PREFIX_OF_OWN_STREAMS } from "./text.ts";

const MENDING_PREFIX = "mend-";
const START_OF_SECOND_READING_FACT = "second reading: ";
const NAME_DIGEST_CHARS = 10;
const FIRST_DEFECT_NUMBER = 1;

export function nameOfMendingStream(read: StreamId, digest: string): StreamId {
  const mark = digest.slice(0, NAME_DIGEST_CHARS);
  return StreamIdSchema.parse(`${PREFIX_OF_OWN_STREAMS}${MENDING_PREFIX}${fitNameOfStream(read)}-${mark}`);
}

function sayOnOneLineWithoutKeys(text: string): string {
  return sentenceInPlaceOfKeys(text) ?? oneLine(text);
}

function sayDefect({ path, line, problem, evidence }: Finding, index: number): string {
  const where = sayOnOneLineWithoutKeys(line === undefined ? path : `${path}:${line}`);
  const shownBy = sayOnOneLineWithoutKeys(evidence);
  return `${index + FIRST_DEFECT_NUMBER}. ${where}: ${sayOnOneLineWithoutKeys(problem)} What shows it: ${shownBy}`;
}

export function intentToMendDefects({ stream, commit, findings }: DefectsInTrunk): string {
  const said = findings.map(sayDefect);
  const fitTo = (defects: readonly string[]) =>
    [
      `Mend the defects that the change of the stream ${stream} left in the trunk.`,
      "",
      `That change entered the trunk as the commit ${commit}. A reading of it after that found ${countWithNoun(findings.length, "defect")}:`,
      "",
      ...defects,
      "",
      "The trunk may have moved since. Each of these defects that still holds is gone when this is done, and a test that fails without the mending holds it. Change nothing else.",
    ].join("\n");
  const roomChars = MAX_INTENT_CHARS - fitTo(said.map(() => "")).length;
  const lengths = said.map((defect) => defect.length);
  const mostChars = mostCharsOfEachText(lengths, roomChars);
  return IntentSchema.parse(fitTo(said.map((defect) => clipTo(defect, mostChars))));
}

export function evidenceOfDefects({ stream, commit, findings }: DefectsInTrunk): string[] {
  const found = countWithNoun(findings.length, "defect");
  return [writeFact(`${START_OF_SECOND_READING_FACT}${stream}`, `found ${found} in the trunk at ${commit}`)];
}

export function isStreamOpenedToMendDefects(history: readonly StoredEvent[]): boolean {
  const opened = ownOpening(history);
  if (opened === undefined) return false;
  return restingOn(opened).some((fact) => fact.startsWith(START_OF_SECOND_READING_FACT));
}
