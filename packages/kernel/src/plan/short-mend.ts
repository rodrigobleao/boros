import { z } from "zod";
import { CommitIdSchema } from "./plan.ts";
import { LinesWithUnnoticedChangesSchema } from "./unnoticed.ts";

const WentShortSchema = z.object({ kind: z.literal("short") });

const whyTriedMendWentWhole = [
  z.object({ kind: z.literal("not_only_tests") }),
  z.object({ kind: z.literal("loosens_test") }),
  z.object({ kind: z.literal("still_unnoticed") }),
  z.object({ kind: z.literal("could_not_be_tried") }),
] as const;

const whyMendMayNotBeShort = [
  z.object({ kind: z.literal("turned_off") }),
  z.object({
    kind: z.literal("too_many_lines"),
    count: z.int().min(1),
    limit: z.int().min(1),
  }),
  z.object({ kind: z.literal("round_owed") }),
  z.object({ kind: z.literal("not_alone") }),
  z.object({ kind: z.literal("unreadable") }),
] as const;

export const TriedMendWentWholeSchema = z.object({
  kind: z.literal("whole"),
  why: z.discriminatedUnion("kind", whyTriedMendWentWhole),
});

export const TriedMendWentSchema = z.discriminatedUnion("kind", [WentShortSchema, TriedMendWentWholeSchema]);
export type TriedMendWent = z.infer<typeof TriedMendWentSchema>;

const WayOfMendSchema = z.discriminatedUnion("kind", [
  WentShortSchema,
  z.object({
    kind: z.literal("whole"),
    why: z.discriminatedUnion("kind", [...whyMendMayNotBeShort, ...whyTriedMendWentWhole]),
  }),
]);

const OpenMendSchema = z.object({ commit: CommitIdSchema, lines: LinesWithUnnoticedChangesSchema });
export type OpenMend = Readonly<z.infer<typeof OpenMendSchema>>;

export const mendEventSchemas = [
  z.object({ type: z.literal("ShortMendOpened"), ...OpenMendSchema.shape }),
  z.object({ type: z.literal("MendWent"), way: WayOfMendSchema }),
] as const;
