import { type ChatMessage, ReviewFindingsRequest, type ReviewState } from "@boros/shared";
import type { Context, Hono } from "hono";
import { announcesReport } from "../analysis/session";

export interface ReviewRoutesDeps {
  /** The report an analysis chat holds (`Heart.reviewOf`); null for any other chat. */
  review: (chatId: string) => ReviewState | null;
  /** Run the proposals of these findings as audited actions, on the user's tap (`Heart.applyFindings`). */
  apply: (chatId: string, findings: number[]) => Promise<{ review: ReviewState; failures: string[] }>;
  /** Mark these findings as not wanted (`Heart.skipFindings`). */
  skip: (chatId: string, findings: number[]) => ReviewState;
}

/**
 * A chat's messages as the UI reads them: the report the chat holds travels as `ChatMessage.review` on the message
 * that announces it (the last one, when the analysis reported again). It is never stored with the message, so what
 * was applied or skipped since is always current.
 */
export function withReview(messages: ChatMessage[], review: ReviewState | null): ChatMessage[] {
  if (!review) return messages;
  const at = messages.findLastIndex((m) => m.role === "system" && announcesReport(m.text, review.type));
  return at < 0 ? messages : messages.map((m, i) => (i === at ? { ...m, review } : m));
}

/**
 * The backlog review API (HEART-83) of an analysis chat: `POST /api/chats/:id/review/apply` runs the proposals of the
 * listed findings, each as its own audited action, and `POST /api/chats/:id/review/skip` marks them as not wanted.
 * Both take `{ findings }`, the positions in the report from 0, and answer the review as it is afterwards.
 */
export function reviewRoutes(app: Hono, d: ReviewRoutesDeps): void {
  /** The findings a request names, or the response that refuses it. */
  const asked = async (c: Context): Promise<{ chat: string; findings: number[] } | Response> => {
    const chat = c.req.param("id") ?? "";
    const body = ReviewFindingsRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success)
      return c.json({ error: "a review request takes { findings }: positions in the report, from 0" }, 400);
    const review = d.review(chat);
    if (!review) return c.json({ error: "this chat has no analysis report" }, 404);
    const missing = body.data.findings.find((f) => f >= review.report.findings.length);
    if (missing !== undefined) return c.json({ error: `the report has no finding ${missing}` }, 400);
    return { chat, findings: body.data.findings };
  };
  const failed = (c: Context, e: unknown) =>
    c.json({ error: e instanceof Error ? e.message : String(e) }, 409);

  app.post("/api/chats/:id/review/apply", async (c) => {
    const req = await asked(c);
    if (req instanceof Response) return req;
    try {
      return c.json(await d.apply(req.chat, req.findings));
    } catch (e) {
      return failed(c, e);
    }
  });
  app.post("/api/chats/:id/review/skip", async (c) => {
    const req = await asked(c);
    if (req instanceof Response) return req;
    try {
      return c.json({ review: d.skip(req.chat, req.findings) });
    } catch (e) {
      return failed(c, e);
    }
  });
}
