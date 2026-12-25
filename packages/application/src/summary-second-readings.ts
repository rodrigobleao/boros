import {
  CommitIdSchema,
  DefectsReportSchema,
  FindingsSchema,
  type Instant,
  InstantSchema,
  RouteSchema,
  StreamIdSchema,
  TierSchema,
} from "@boros/kernel";
import { z } from "zod";
import type { StoredEvent } from "./ports.ts";

export const SecondReadingToldSchema = z.object({
  stream: StreamIdSchema,
  intent: z.string().optional(),
  commit: CommitIdSchema,
  tier: TierSchema,
  route: RouteSchema.optional(),
  verdict: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("waiting") }),
    z.object({ kind: z.literal("no_defect_found") }),
    z.object({
      kind: z.literal("defects_found"),
      count: z.number().int().positive(),
      findings: FindingsSchema,
    }),
    z.object({ kind: z.literal("no_verdict"), why: z.string() }),
    z.object({ kind: z.literal("no_other_route") }),
  ]),
  defectsReport: DefectsReportSchema.optional(),
  at: InstantSchema,
});
export type SecondReadingTold = z.infer<typeof SecondReadingToldSchema>;

type EventType = StoredEvent["body"]["type"];
type EventOfType<Type extends EventType> = StoredEvent & {
  readonly body: Extract<StoredEvent["body"], { type: Type }>;
};

function lastEventOfType<Type extends EventType>(
  history: readonly StoredEvent[],
  type: Type,
): EventOfType<Type> | undefined {
  return history.findLast((event): event is EventOfType<Type> => event.body.type === type);
}

function verdictToldOf(
  recorded: EventOfType<"SecondReadingRecorded"> | undefined,
): SecondReadingTold["verdict"] {
  if (recorded === undefined) return { kind: "waiting" };
  const { verdict } = recorded.body;
  return verdict.kind === "defects_found" ? { ...verdict, count: verdict.findings.length } : verdict;
}

export function secondReadingToldOf(
  history: readonly StoredEvent[],
  intent: string | undefined,
  { since, until }: { readonly since: Instant; readonly until: Instant },
): SecondReadingTold[] {
  const happened = history.filter(({ meta }) => meta.occurredAt <= until);
  const merged = lastEventOfType(happened, "StreamMerged");
  const assessed = lastEventOfType(happened, "ChangeAssessed");
  const asked = lastEventOfType(happened, "SecondReadingAsked");
  const recorded = lastEventOfType(happened, "SecondReadingRecorded");
  const latest = recorded ?? asked;
  if (merged === undefined || assessed === undefined || latest === undefined) return [];
  const { stream, occurredAt: at } = latest.meta;
  if (recorded !== undefined && at < since) return [];
  return [
    {
      stream,
      intent,
      commit: merged.body.commit,
      tier: assessed.body.tier,
      route: asked?.body.route,
      verdict: verdictToldOf(recorded),
      defectsReport: lastEventOfType(happened, "DefectsReported")?.body.report,
      at,
    },
  ];
}
