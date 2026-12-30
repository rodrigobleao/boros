import { InstantSchema, OrganizationIdSchema, ProjectIdSchema } from "@boros/kernel";
import { z } from "zod";
import { OrderIdSchema, type ScopeOfOrder } from "./order-to-hold-back.ts";

export const COMMAND_THAT_LIFTS_ORDER = "boros go";

const ScopeOfNoticeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("installation") }),
  z.object({ kind: z.literal("project"), organization: OrganizationIdSchema, project: ProjectIdSchema }),
]);

export const DrainEndedNoticeSchema = z.object({
  kind: z.literal("drain_ended"),
  id: OrderIdSchema,
  scope: ScopeOfNoticeSchema,
  since: InstantSchema,
  endedAt: InstantSchema,
  streamsWaiting: z.number().int().nonnegative(),
  goOnWith: z.literal(COMMAND_THAT_LIFTS_ORDER),
});
export type DrainEndedNotice = z.infer<typeof DrainEndedNoticeSchema>;

export function writeScopeForNotice(scope: ScopeOfOrder): DrainEndedNotice["scope"] {
  return scope.kind === "installation" ? scope : { kind: "project", ...scope.origin };
}
