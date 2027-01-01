import { z } from "zod";
import { EffectIdSchema } from "../shared/ids.ts";
import { InstantSchema } from "../shared/instant.ts";
import { accept } from "../shared/result.ts";
import { type CommandOf, type Decision, reject } from "./decision.ts";
import { type EventOf, inconsistent } from "./evolution.ts";
import type { StreamState } from "./state.ts";

export const MAX_SIGNAL_NAME_CHARS = 40;
export const MAX_LOST_OUTPUT_END_CHARS = 4_096;

const SIGNAL_NAME_PATTERN = /^SIG[A-Z0-9]+$/;

const workOfProcess = { work: z.enum(["run", "gates"]), effect: EffectIdSchema };

export const ProcessesEndedSchema = z.object({ ...workOfProcess, count: z.number().int().positive() });

export const EndingOfLostStartSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("exit_code"), exitCode: z.number().int().nonnegative() }),
  z.object({
    kind: z.literal("signal"),
    signal: z.string().regex(SIGNAL_NAME_PATTERN).max(MAX_SIGNAL_NAME_CHARS),
  }),
  z.object({ kind: z.literal("ended_by_boros") }),
  z.object({ kind: z.literal("not_known") }),
]);
export type EndingOfLostStart = z.infer<typeof EndingOfLostStartSchema>;

export const WorkStartLostSchema = z.object({
  ...workOfProcess,
  ending: EndingOfLostStartSchema,
  lastAliveAt: InstantSchema.positive().optional(),
  ranForMs: z.number().int().positive().optional(),
  outputEnd: z.string().min(1).max(MAX_LOST_OUTPUT_END_CHARS).optional(),
});

export const processEventSchemas = [
  z.object({ type: z.literal("ProcessesEnded"), ...ProcessesEndedSchema.shape }),
  z.object({ type: z.literal("WorkStartLost"), ...WorkStartLostSchema.shape }),
] as const;

type ToldOfProcess = EventOf<"ProcessesEnded" | "WorkStartLost">;

function recordOfOpenedStream(state: StreamState, event: ToldOfProcess): Decision {
  const isTaken = state.status !== "absent" && state.status !== "inconsistent";
  return isTaken ? accept([event]) : reject(state, "unexpected_command");
}

export function onProcessesEnded(state: StreamState, command: CommandOf<"RecordProcessesEnded">): Decision {
  return recordOfOpenedStream(state, { ...command, type: "ProcessesEnded" });
}

export function onWorkStartLost(state: StreamState, command: CommandOf<"RecordWorkStartLost">): Decision {
  return recordOfOpenedStream(state, { ...command, type: "WorkStartLost" });
}

export function keepStateOfOpenedStream(state: StreamState, event: ToldOfProcess): StreamState {
  return state.status === "absent" ? inconsistent(state, event) : state;
}
