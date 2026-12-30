import { describeParkReason, type Notice, START_OF_MARK_OF_BOROS } from "@boros/application";
import { MAX_INTENT_CHARS, type StreamId, type Tier } from "@boros/kernel";
import { AUTONOMY_LABEL } from "../constants.ts";

/**
 * The mark of the comment that says an issue was taken. Whoever reads the issue does not see it.
 * boros looks for it before it writes, and writes nothing where it is.
 */
export const TAKEN_MARK = `${START_OF_MARK_OF_BOROS}taken -->`;
export const TOO_LONG_MARK = `${START_OF_MARK_OF_BOROS}too-long -->`;

/**
 * The mark of the comment that says how a stream ended. It names the notice, not the stream: a
 * stream that is taken up again ends again, and each end is said once.
 */
export function markOf(notice: Notice): string {
  return `${START_OF_MARK_OF_BOROS}${notice.ending} ${notice.id} -->`;
}

/**
 * What boros says in an issue when it takes it. When a label named up to which tier the change
 * enters the trunk by itself, it says what it understood, so that whoever asked sees it before the work.
 */
export function takenComment(stream: StreamId, autonomy?: Tier): string {
  return [
    `boros took this issue as the stream \`${stream}\`.`,
    "It read the title, the text, the labels and the comments of whoever may ask for work, as they were then, and reads nothing that is written here later.",
    ...(autonomy === undefined
      ? []
      : [
          `The label \`${AUTONOMY_LABEL}${autonomy}\` lets a change of up to ${autonomy} into the trunk by itself.`,
        ]),
    "How the work ends is said here.",
  ].join(" ");
}

export function writeTooLongComment(chars: number): string {
  const [length, most] = [chars, MAX_INTENT_CHARS].map((count) => count.toLocaleString("en-US"));
  return [
    `boros did not take this issue: its title, its text and the comments of whoever may ask for work have ${length} characters together, the most that boros takes is ${most}, and it cuts no request.`,
    "Once they are shorter, boros takes it by itself.",
  ].join(" ");
}

/**
 * What may be done with a parked stream, by why it is parked. It is said for whoever wants to do
 * it: the stream is over either way, and nothing waits for it. A change above what the request lets
 * into the trunk is let in as it is, and taking its stream up again would not do that.
 */
function afterwards(notice: Notice): string {
  return notice.reason === "needs_authorization"
    ? `This issue stays open, and nothing waits for it. \`boros authorize ${notice.stream}\` lets this change into the trunk as it is. A new issue that also carries a label such as \`${AUTONOMY_LABEL}T3\` asks again, and says what may enter.`
    : `This issue stays open. \`boros resume ${notice.stream}\` takes the stream up again.`;
}

/**
 * What boros says in an issue when the stream of the issue is over. A stream that changed nothing
 * says so, because the request already held: the issue is closed all the same.
 */
export function overComment(notice: Notice): string {
  const stream = `\`${notice.stream}\``;
  if (notice.ending === "merged") {
    const commit = notice.commit === undefined ? "" : `, as the commit ${notice.commit}`;
    const held = notice.changedNothing ? " The request already held, and nothing was changed." : "";
    return `The work of the stream ${stream} is in the trunk${commit}.${held}`;
  }
  const { reason } = notice;
  return [
    `The stream ${stream} stopped before the trunk, and is parked: \`${reason ?? "unknown"}\`.`,
    ...(reason === undefined ? [] : [`Why: ${describeParkReason(reason)}`]),
    afterwards(notice),
  ].join("\n\n");
}
