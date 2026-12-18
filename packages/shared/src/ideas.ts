import { z } from "zod";

/**
 * Ideas (ADR 0100): quick captures kept by the heart, separate from cards. The device makes the id, so a capture
 * saved offline can be sent again until it is acknowledged without ever storing two ideas.
 */
export const IDEA_ID = /^[A-Za-z0-9_-]{8,64}$/;
export const IDEA_TEXT_MAX = 20_000;

export const IdeaId = z.string().regex(IDEA_ID, "id must be 8 to 64 letters, digits, - or _");
/** `deleted` is what stays of an idea the user removed: its id, so a late resend of it stores nothing again. */
export const IdeaStatus = z.enum(["open", "interviewed", "deleted"]);
export type IdeaStatus = z.infer<typeof IdeaStatus>;

export const Idea = z.object({
  id: IdeaId,
  project: z.string(),
  text: z.string(),
  status: IdeaStatus,
  createdAt: z.string(),
  /** The chat an interview opened, once there is one. */
  sessionId: z.string().nullable(),
});
export type Idea = z.infer<typeof Idea>;

/** POST /api/projects/:slug/ideas */
export const CreateIdeaRequest = z.strictObject({
  id: IdeaId,
  text: z.string().trim().min(1).max(IDEA_TEXT_MAX),
});
export type CreateIdeaRequest = z.infer<typeof CreateIdeaRequest>;

/** The first non-empty line of an idea: its title on the board. */
export function ideaTitle(text: string): string {
  const line = text.split("\n").find((l) => l.trim() !== "") ?? "";
  const t = line.trim();
  return t.length > 120 ? `${t.slice(0, 119)}…` : t;
}
