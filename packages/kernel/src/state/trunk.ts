import { z } from "zod";
import { PlaceSchema } from "../plan/place.ts";
import { SummarySchema } from "../plan/plan.ts";
import { GateFailureSchema } from "../plan/run.ts";
import { accept } from "../shared/result.ts";
import { type CommandOf, type Decision, reject } from "./decision.ts";
import type { StreamEvent } from "./events.ts";
import { findTrunkCommitAfterEntry } from "./events-trunk.ts";
import { type EventOf, from, inconsistent, isIn } from "./evolution.ts";
import type { StreamState } from "./state.ts";

// why: a check that fails now and then is not the trunk being broken; held by "is red when it was refused twice, and asked again after the first refusal"
export const TRUNK_READINGS = 2;

export const FIRST_READING = 1;

export const ReadingSchema = z.number().int().min(FIRST_READING).max(TRUNK_READINGS);

export const TrunkOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("passed"), standsOn: PlaceSchema.optional() }),
  z.object({ kind: z.literal("refused"), ...GateFailureSchema.shape }),
  z.object({ kind: z.literal("unread"), why: SummarySchema }),
]);
export type TrunkOutcome = z.infer<typeof TrunkOutcomeSchema>;

export function onTrunkReport(state: StreamState, command: CommandOf<"ReportTrunk">): Decision {
  if (state.status !== "merged") return reject(state, "unexpected_command");
  const { trunk } = state;
  const awaited = trunk.kind === "asked" && trunk.reading === command.reading;
  // why: a report that comes back late after a crash is told again and has to change nothing; held by "adds nothing once it is read, and still takes the report, so that repeating it is harmless"
  if (!awaited || command.commit !== findTrunkCommitAfterEntry(state)) return accept([]);
  const { outcome } = command;
  switch (outcome.kind) {
    case "passed": {
      const { standsOn } = outcome;
      return accept([{ type: "TrunkPassed", ...(standsOn === undefined ? {} : { standsOn }) }]);
    }
    case "unread":
      return accept([{ type: "TrunkUnread", why: outcome.why }]);
    case "refused": {
      const { gate, detail } = outcome;
      const last = trunk.reading >= TRUNK_READINGS;
      return accept([{ type: last ? "TrunkFailed" : "TrunkAskedAgain", gate, detail }]);
    }
  }
}

type TrunkEvent = EventOf<"TrunkAskedAgain" | "TrunkPassed" | "TrunkFailed" | "TrunkUnread">;

const TRUNK_EVENTS: ReadonlySet<StreamEvent["type"]> = new Set([
  "TrunkAskedAgain",
  "TrunkPassed",
  "TrunkFailed",
  "TrunkUnread",
]);

export function isTrunkRead(event: StreamEvent): event is TrunkEvent {
  return TRUNK_EVENTS.has(event.type);
}

export function afterEntry(state: StreamState, event: EventOf<"StreamMerged">): StreamState {
  const trunk = { kind: "asked", reading: FIRST_READING } as const;
  const { commit, trunkMovedTo } = event;
  const past = trunkMovedTo === undefined ? {} : { trunkMovedTo };
  return from(state, "integrating", event, () => ({ status: "merged", commit, ...past, trunk }));
}

const VERDICT_RECORDED_BY_EVENT = {
  TrunkPassed: "green",
  TrunkFailed: "red",
  TrunkUnread: "unread",
} as const;

export function afterTrunkRead(state: StreamState, event: TrunkEvent): StreamState {
  if (!isIn(state, "merged") || state.trunk.kind !== "asked") return inconsistent(state, event);
  if (event.type === "TrunkAskedAgain") {
    return { ...state, trunk: { kind: "asked", reading: state.trunk.reading + 1 } };
  }
  return { ...state, trunk: { kind: "read", verdict: VERDICT_RECORDED_BY_EVENT[event.type] } };
}
