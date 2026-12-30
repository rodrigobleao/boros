import type { Instant } from "@boros/kernel";
import { writeInstantAsDate } from "./text.ts";

const COMMENTS_FOLLOW =
  "The comments on this request, by people who may ask for work, the oldest first. Where one corrects what stands above it, the comment holds:";

const BETWEEN_PARTS = "\n\n";
const RETURN_AND_NEW_LINE = "\r\n";

type CommentToTell = { readonly by: string; readonly writtenAt: Instant; readonly text: string };

export type TextsOfRequest = {
  readonly title: string;
  readonly body: string;
  readonly comments: readonly CommentToTell[];
};

function endLinesOneWay(text: string): string {
  return text.replaceAll(RETURN_AND_NEW_LINE, "\n").trim();
}

function tellComment({ by, writtenAt, text }: CommentToTell): string[] {
  const words = endLinesOneWay(text);
  return words === "" ? [] : [`${by} wrote at ${writeInstantAsDate(writtenAt)}:\n${words}`];
}

export function joinTitleTextAndComments({ title, body, comments }: TextsOfRequest): string {
  const told = comments.flatMap(tellComment);
  return [title.trim(), endLinesOneWay(body), ...(told.length === 0 ? [] : [COMMENTS_FOLLOW, ...told])]
    .filter((part) => part !== "")
    .join(BETWEEN_PARTS);
}

export function leaveOutComments(intent: string): string {
  const start = intent.indexOf(`${BETWEEN_PARTS}${COMMENTS_FOLLOW}${BETWEEN_PARTS}`);
  return start === -1 ? intent : intent.slice(0, start);
}
