import { z } from "zod";
import { CommitsOfJoiningSchema, JoinedClashSchema } from "../plan/clashing-paths.ts";
import { PlaceSchema } from "../plan/place.ts";
import { type CommitId, CommitIdSchema, SummarySchema } from "../plan/plan.ts";
import { GateFailureSchema, RefusalOfJoiningSchema, RouteSchema } from "../plan/run.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import type { StreamEvent } from "./events.ts";
import { startConditionFields } from "./events-run.ts";

export const MAX_STREAMS_ENTERED_WITH = 31;

export const EnteredTogetherSchema = z.object({
  enteredWith: z.array(StreamIdSchema).min(1).max(MAX_STREAMS_ENTERED_WITH).optional(),
  trunkMovedTo: CommitIdSchema.optional(),
});

type HowStreamEntered = { readonly commit: CommitId } & z.infer<typeof EnteredTogetherSchema>;

type TrunkReading =
  | { readonly kind: "asked"; readonly reading: number }
  | { readonly kind: "read"; readonly verdict: "green" | "red" | "unread" };

export type InTrunk = {
  readonly status: "merged";
  readonly commit: CommitId;
  readonly trunkMovedTo?: CommitId;
  readonly trunk: TrunkReading;
};

export function copyHowStreamEntered({ commit, enteredWith, trunkMovedTo }: HowStreamEntered) {
  const isTrunkPastStream = trunkMovedTo !== undefined && trunkMovedTo !== commit;
  return {
    commit,
    ...(enteredWith === undefined ? {} : { enteredWith }),
    ...(isTrunkPastStream ? { trunkMovedTo } : {}),
  };
}

export function findTrunkCommitAfterEntry({ commit, trunkMovedTo }: InTrunk): CommitId {
  return trunkMovedTo ?? commit;
}

export const trunkEventSchemas = [
  z.object({ type: z.literal("TrunkAskedAgain"), ...GateFailureSchema.shape }),
  z.object({ type: z.literal("TrunkPassed"), standsOn: PlaceSchema.optional() }),
  z.object({ type: z.literal("TrunkFailed"), ...GateFailureSchema.shape }),
  z.object({ type: z.literal("TrunkUnread"), why: SummarySchema }),
] as const;

const NextAfterJoinedReviewSchema = z.enum(["trunk", "checks", "checks_and_last_gates"]);
export type NextAfterJoinedReview = z.infer<typeof NextAfterJoinedReviewSchema>;

const UndoneJoiningSchema = CommitsOfJoiningSchema.extend({ refusal: RefusalOfJoiningSchema });
export type UndoneJoining = Readonly<z.infer<typeof UndoneJoiningSchema>>;

export const joinedClashEventSchemas = [
  z.object({ type: z.literal("ClashJoined"), ...JoinedClashSchema.shape }),
  z.object({
    type: z.literal("JoinedReviewAsked"),
    reviewer: RouteSchema,
    next: NextAfterJoinedReviewSchema,
    ...startConditionFields,
  }),
  z.object({ type: z.literal("JoiningUndone"), ...UndoneJoiningSchema.shape }),
] as const;

export type EventOfJoinedClash = z.infer<(typeof joinedClashEventSchemas)[number]>;

export const EVENTS_OF_JOINED_CLASH = ["ClashJoined", "JoinedReviewAsked", "JoiningUndone"] as const;

export function isEventOfJoinedClash(event: StreamEvent): event is EventOfJoinedClash {
  return EVENTS_OF_JOINED_CLASH.some((type) => type === event.type);
}
