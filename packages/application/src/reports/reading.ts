import { InstantSchema, StreamIdSchema } from "@boros/kernel";
import { z } from "zod";
import { SignalSchema } from "./signal.ts";

export const CERTAINTIES_OF_CAUSE = ["certain", "guess"] as const;
export const OWNERS_OF_CAUSE = ["request", "plan", "project_code", "boros", "outside"] as const;
export const SIZES_OF_CHANGE = ["small", "large"] as const;

export const judgementFields = {
  certainty: z.enum(CERTAINTIES_OF_CAUSE),
  belongsTo: z.enum(OWNERS_OF_CAUSE),
};

export const ProposalOfFindingSchema = z.object({
  change: z.string(),
  size: z.enum(SIZES_OF_CHANGE),
  number: z.string(),
});
export type ProposalOfFinding = z.infer<typeof ProposalOfFindingSchema>;

export const MendedSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("stream"), stream: StreamIdSchema }),
  z.object({ kind: z.literal("commit"), commit: z.string() }),
]);
export type Mended = z.infer<typeof MendedSchema>;

export const FindingOfReadingSchema = z.object({
  streams: z.array(StreamIdSchema),
  signals: z.array(SignalSchema),
  happened: z.string(),
  quote: z.string(),
  cause: z.string(),
  ...judgementFields,
  mended: MendedSchema,
  proposal: ProposalOfFindingSchema.optional(),
  mayBeWrong: z.string(),
});
export type FindingOfReading = z.infer<typeof FindingOfReadingSchema>;

const fieldsOfEveryReading = {
  since: InstantSchema,
  until: InstantSchema,
  known: z.number().int().nonnegative(),
};

export const ReadingSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("quiet"), ...fieldsOfEveryReading }),
  z.object({
    kind: z.literal("read"),
    ...fieldsOfEveryReading,
    signals: z.array(SignalSchema),
    findings: z.array(FindingOfReadingSchema),
    unexplained: z.array(SignalSchema),
  }),
]);
export type Reading = z.infer<typeof ReadingSchema>;
