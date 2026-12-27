import {
  clipTo,
  oneLine,
  type QueueStopNotice,
  type StreamOfQueueStop,
  writeInstantAsDate,
} from "@boros/application";

export const MAX_QUOTE_IN_CHAT_CHARS = 200;

const NO_WORDS = "nothing";

function quoteLetterByLetter(text: string): string {
  const words = clipTo(oneLine(text), MAX_QUOTE_IN_CHAT_CHARS);
  // why: a chat reads <!channel> as a call to everybody, also between marks of code; held by "calls nobody and makes no link, whatever the command and the run wrote"
  const calling = words.replaceAll("<", "‹").replaceAll(">", "›").replaceAll("`", "'");
  return calling === "" ? NO_WORDS : `\`${calling}\``;
}

function quoteFirstLinesForChat({ firstLines }: QueueStopNotice): string[] {
  const lines = firstLines.split("\n").filter((line) => oneLine(line) !== "");
  return lines.length === 0 ? [NO_WORDS] : lines.map(quoteLetterByLetter);
}

function describeLastRunForChat({ stream, lastRun }: StreamOfQueueStop): string {
  switch (lastRun.kind) {
    case "answered":
      return `The last run of the stream ${stream} answered: ${quoteLetterByLetter(lastRun.answer)}`;
    case "none_started":
      return `No run of the stream ${stream} had started.`;
  }
}

export function writeQueueStopForChat(notice: QueueStopNotice): string {
  const { id, organization, project, since, gate, streams } = notice;
  return [
    `The queue of the project ${project} of ${organization} has been stopped since ${writeInstantAsDate(since)}: the command ${quoteLetterByLetter(gate)} could not run for two streams in a row. What needs it waits, and goes on by itself when a rehearsal of the trunk passes.`,
    "The first lines that came of the command:",
    ...quoteFirstLinesForChat(notice),
    ...streams.map(describeLastRunForChat),
    `Notice ${id}.`,
  ].join("\n");
}
