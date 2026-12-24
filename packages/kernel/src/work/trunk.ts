import { z } from "zod";
import { accept } from "../shared/result.ts";
import { type CommandOf, type Decision, reject } from "./decision.ts";
import type { StreamEvent } from "./events.ts";
import { type EventOf, from, inconsistent, isIn } from "./evolution.ts";
import { SummarySchema } from "./plan.ts";
import { GateFailureSchema } from "./run.ts";
import type { StreamState } from "./state.ts";

/**
 * The rules of the trunk after a change entered it: its checks are asked whether it is still sound
 * at the commit that holds the change, and what they say is written in the log of the stream that
 * entered. The stream stays in the trunk whatever they say: they judge the trunk, not the stream.
 */

/**
 * A trunk is called red only when its checks refused it this many times in a row: a check that
 * fails now and then is not the trunk being broken, and the stream that entered would be blamed.
 */
export const TRUNK_READINGS = 2;

/** The reading of the trunk that its entry asks for first. */
export const FIRST_READING = 1;

/** Which reading of the trunk after an entry a report answers, counted from one. */
export const ReadingSchema = z.number().int().min(FIRST_READING).max(TRUNK_READINGS);

/**
 * What the checks said of the trunk: it passed, a check refused it and why, or nothing could be
 * read of it, as when no check judged the commit. A trunk that was not read is neither sound nor
 * broken.
 */
export const TrunkOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("passed") }),
  z.object({ kind: z.literal("refused"), ...GateFailureSchema.shape }),
  z.object({ kind: z.literal("unread"), why: SummarySchema }),
]);
export type TrunkOutcome = z.infer<typeof TrunkOutcomeSchema>;

/**
 * A pass at either reading is green, a question that failed is unread, and a refusal is red only
 * at the last reading: before it, the trunk is asked again. A report of a reading that is not the
 * one awaited, as one that came back late after a crash, or of a trunk already read, adds nothing:
 * it is accepted, so that repeating it is harmless.
 */
export function onTrunkReport(state: StreamState, command: CommandOf<"ReportTrunk">): Decision {
  if (state.status !== "merged") return reject(state, "unexpected_command");
  const { trunk } = state;
  const awaited = trunk.kind === "asked" && trunk.reading === command.reading;
  if (!awaited || command.commit !== state.commit) return accept([]);
  const { outcome } = command;
  switch (outcome.kind) {
    case "passed":
      return accept([{ type: "TrunkPassed" }]);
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

/** Whether an event says what was read of the trunk after the change of the stream entered it: it follows the rules of this file, apart from those of the work. */
export function isTrunkRead(event: StreamEvent): event is TrunkEvent {
  return TRUNK_EVENTS.has(event.type);
}

/** A stream whose change entered the trunk, which is read after it, at its first reading. */
export function afterEntry(state: StreamState, event: EventOf<"StreamMerged">): StreamState {
  const trunk = { kind: "asked", reading: FIRST_READING } as const;
  return from(state, "integrating", event, () => ({ status: "merged", commit: event.commit, trunk }));
}

/** The verdict that each event that ends the reading of the trunk records. */
const VERDICTS = { TrunkPassed: "green", TrunkFailed: "red", TrunkUnread: "unread" } as const;

/**
 * What the checks said of the trunk, while it is still being read: another reading is asked for, or
 * the trunk is read. Any of them after the trunk was read cannot follow.
 */
export function afterTrunkRead(state: StreamState, event: TrunkEvent): StreamState {
  if (!isIn(state, "merged") || state.trunk.kind !== "asked") return inconsistent(state, event);
  if (event.type === "TrunkAskedAgain") {
    return { ...state, trunk: { kind: "asked", reading: state.trunk.reading + 1 } };
  }
  return { ...state, trunk: { kind: "read", verdict: VERDICTS[event.type] } };
}
