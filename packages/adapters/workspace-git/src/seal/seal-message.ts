import { oneLine, type SealLabel } from "@boros/application";
import type { StreamId } from "@boros/kernel";

/** The line that names the run in the message of the commit that sealed it. */
const RUN_TRAILER = "Boros-Run";

/** The line that says who did the work of the commit: the runtime and its model. */
const MODEL_TRAILER = "Boros-Model";

/** The start of the line that boros writes in every commit it makes for a stream. */
export function ownMark(stream: StreamId): string {
  return `${RUN_TRAILER}: ${stream} `;
}

export function listStepsNamedInMessage(stream: StreamId, message: readonly string[]): number[] {
  const start = `${ownMark(stream)}step `;
  const marks = message.filter((line) => line.startsWith(start));
  return marks.flatMap((mark) => mark.slice(start.length).split(" ", 1).map(Number));
}

/**
 * The line that names the seal. The ask makes it different every time the stream asks for a seal,
 * also when the same step and attempt are sealed again after a review sent the work back.
 */
export function trailerOf(stream: StreamId, label: SealLabel): string {
  return `${ownMark(stream)}step ${label.step} attempt ${label.attempt}${endOfMarkOfAsk(label.ask)}`;
}

function endOfMarkOfAsk(ask: number): string {
  return ` ask ${ask}`;
}

export function isMarkOfAsk(mark: string, ask: number): boolean {
  return mark.endsWith(endOfMarkOfAsk(ask));
}

export function messageOf(label: SealLabel, trailer: string): string {
  const madeBy = label.madeBy === undefined ? "" : `\n${MODEL_TRAILER}: ${oneLine(label.madeBy)}`;
  const requested = (label.issueReferencesAskedByIntent ?? []).map((line) => `\n${oneLine(line)}`).join("");
  return `${oneLine(label.title)}\n\n${trailer}${madeBy}${requested}`;
}
