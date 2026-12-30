import { InstantSchema } from "@boros/kernel";
import { z } from "zod";

export const PageSaysSchema = z.object({ claim: z.string(), quote: z.string(), address: z.string() });

const WordsOfPageKeptSchema = PageSaysSchema.extend({ question: z.string() });
export type WordsOfPageKept = z.infer<typeof WordsOfPageKeptSchema>;

export const ResearchOfWeekSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("answered"), until: InstantSchema, pages: z.array(WordsOfPageKeptSchema) }),
  z.object({ kind: z.literal("failed"), until: InstantSchema, why: z.string() }),
]);
export type ResearchOfWeek = z.infer<typeof ResearchOfWeekSchema>;
