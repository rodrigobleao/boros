import { z } from "zod";

/** `interview`: backlog interviews and `lick all`. */
export const interviewSection = z.object({
  maxQuestionsPerRound: z.number().int().min(1).max(10),
  /** How many interview chats `lick all` keeps open at once, by the queue's mode (ADR 0030). */
  maxParallel: z.object({
    autonomous: z.number().int().min(1).max(20),
    manual: z.number().int().min(1).max(20),
  }),
  /** How many times in a row an autonomous interview's head hears its failed actions' error and tries again. */
  actionRetries: z.number().int().min(0).max(10),
});
