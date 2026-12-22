import type { Notice } from "@boros/application";
import type { StreamId } from "@boros/kernel";

/**
 * The mark of the comment that says an issue was taken. Whoever reads the issue does not see it.
 * boros looks for it before it writes, and writes nothing where it is.
 */
export const TAKEN_MARK = "<!-- boros:taken -->";

/**
 * The mark of the comment that says how a stream ended. It names the notice, not the stream: a
 * stream that is taken up again ends again, and each end is said once.
 */
export function markOf(notice: Notice): string {
  return `<!-- boros:${notice.ending} ${notice.id} -->`;
}

/** What boros says in an issue when it takes it. */
export function takenComment(stream: StreamId): string {
  return [
    `boros took this issue as the stream \`${stream}\`.`,
    "It read the title and the text as they were then, and reads nothing that is written here later.",
    "How the work ends is said here.",
  ].join(" ");
}

/** What starts each line of a text that is shown letter by letter. */
const VERBATIM = "    ";

/**
 * A text shown as it is. An agent wrote part of what a parked stream says of itself, and shown
 * this way nothing in it calls a person, draws a picture or passes for a mark of boros.
 */
function verbatim(text: string): string {
  const lines = text.replaceAll("\r", "").split("\n");
  return lines.map((line) => `${VERBATIM}${line}`).join("\n");
}

/** What boros says in an issue when the stream of the issue is over. */
export function overComment(notice: Notice): string {
  const stream = `\`${notice.stream}\``;
  if (notice.ending === "merged") {
    const commit = notice.commit === undefined ? "" : `, as the commit ${notice.commit}`;
    return `The work of the stream ${stream} is in the trunk${commit}.`;
  }
  const detail = notice.detail?.trim() ?? "";
  return [
    `The stream ${stream} stopped before the trunk, and is parked: \`${notice.reason ?? "unknown"}\`.`,
    ...(detail === "" ? [] : [verbatim(detail)]),
    `This issue stays open. \`boros resume ${notice.stream}\` takes the stream up again.`,
  ].join("\n\n");
}
