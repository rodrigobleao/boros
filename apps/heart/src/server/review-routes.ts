import type { ChatMessage, ReviewState } from "@boros/shared";
import { announcesReport } from "../analysis/session";

/** The review with every string of it, and every JSON property name, passed through `mask`, so the chat never exposes what transcripts hide. */
export function maskReview(review: ReviewState, mask: (text: string) => string): ReviewState {
  const walk = (v: unknown): unknown =>
    typeof v === "string"
      ? mask(v)
      : Array.isArray(v)
        ? v.map(walk)
        : v !== null && typeof v === "object"
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [mask(k), walk(x)]))
          : v;
  const proposals = review.proposals
    ? Object.fromEntries(
        Object.entries(review.proposals).map(([k, v]) => [
          k,
          v.reason === undefined ? v : { ...v, reason: mask(v.reason) },
        ]),
      )
    : undefined;
  return {
    ...review,
    report: walk(review.report) as ReviewState["report"],
    ...(proposals ? { proposals } : {}),
  };
}

/**
 * A chat's messages as the UI reads them: the report the chat holds travels as `ChatMessage.review` on the message
 * that announces it (the last one, when the analysis reported again). It is never stored with the message, so what
 * was applied or skipped since is always current.
 */
export function withReview(
  messages: ChatMessage[],
  held: ReviewState | null,
  mask?: (text: string) => string,
): ChatMessage[] {
  if (!held) return messages;
  const review = mask ? maskReview(held, mask) : held;
  const at = messages.findLastIndex((m) => m.role === "system" && announcesReport(m.text, review.type));
  return at < 0
    ? messages
    : messages.map((m, i) => (i === at ? { ...m, review: { ...review, chat: m.sessionId } } : m));
}
