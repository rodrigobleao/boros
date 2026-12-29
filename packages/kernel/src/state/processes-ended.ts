import { z } from "zod";
import { EffectIdSchema } from "../shared/ids.ts";
import { accept } from "../shared/result.ts";
import { type CommandOf, type Decision, reject } from "./decision.ts";
import { type EventOf, inconsistent } from "./evolution.ts";
import type { StreamState } from "./state.ts";

export const ProcessesEndedSchema = z.object({
  work: z.enum(["run", "gates"]),
  effect: EffectIdSchema,
  count: z.number().int().positive(),
});

export function onProcessesEnded(state: StreamState, command: CommandOf<"RecordProcessesEnded">): Decision {
  if (state.status === "absent" || state.status === "inconsistent") {
    return reject(state, "unexpected_command");
  }
  const { work, effect, count } = command;
  return accept([{ type: "ProcessesEnded", work, effect, count }]);
}

export function afterProcessesEnded(state: StreamState, event: EventOf<"ProcessesEnded">): StreamState {
  return state.status === "absent" ? inconsistent(state, event) : state;
}
