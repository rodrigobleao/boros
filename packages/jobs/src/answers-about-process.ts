import { z } from "zod";

const AnswerOfPsSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("ps_exited"),
    exitCode: z.number(),
    isCutByLimit: z.boolean(),
    printed: z.string(),
    complaint: z.string().optional(),
  }),
  z.object({
    kind: z.literal("ps_signalled"),
    signal: z.string(),
    isCutByLimit: z.boolean(),
    printed: z.string(),
  }),
  z.object({ kind: z.literal("ps_cut_before_exit"), printed: z.string() }),
  z.object({ kind: z.literal("ps_not_asked"), why: z.string() }),
]);
export type AnswerOfPs = z.infer<typeof AnswerOfPsSchema>;

const AnswerOfProcSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("proc_read"), stat: z.string() }),
  z.object({ kind: z.literal("proc_has_none"), why: z.string() }),
  z.object({ kind: z.literal("proc_not_read"), why: z.string() }),
]);
export type AnswerOfProc = z.infer<typeof AnswerOfProcSchema>;

export const AnswerAboutProcessSchema = z.discriminatedUnion("kind", [AnswerOfPsSchema, AnswerOfProcSchema]);
export type AnswerAboutProcess = z.infer<typeof AnswerAboutProcessSchema>;
