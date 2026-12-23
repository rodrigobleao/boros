import type { SealLabel } from "@boros/application";
import type { StreamId } from "@boros/kernel";

/** The line that names the run in the message of the commit that sealed it. */
const RUN_TRAILER = "Boros-Run";

/** The line that says who did the work of the commit: the runtime and its model. */
const MODEL_TRAILER = "Boros-Model";

/** The start of the line that boros writes in every commit it makes for a stream. */
export function ownMark(stream: StreamId): string {
  return `${RUN_TRAILER}: ${stream} `;
}

/**
 * The line that names the seal. The ask makes it different every time the stream asks for a seal,
 * also when the same step and attempt are sealed again after a review sent the work back.
 */
export function trailerOf(stream: StreamId, label: SealLabel): string {
  return `${ownMark(stream)}step ${label.step} attempt ${label.attempt} ask ${label.ask}`;
}

function oneLine(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

/** The message of the commit of a step: its title, the run that did it and, when known, who did the work. */
export function messageOf(label: SealLabel, trailer: string): string {
  const madeBy = label.madeBy === undefined ? "" : `\n${MODEL_TRAILER}: ${oneLine(label.madeBy)}`;
  return `${oneLine(label.title)}\n\n${trailer}${madeBy}`;
}
