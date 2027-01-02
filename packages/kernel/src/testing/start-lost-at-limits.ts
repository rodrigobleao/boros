import { EffectIdSchema, ID_MAX_CHARS } from "../shared/ids.ts";
import type { StreamCommand } from "../state/commands.ts";
import { MAX_LOST_OUTPUT_END_CHARS, MAX_SIGNAL_NAME_CHARS } from "../state/processes-ended.ts";

type StartLost = Extract<StreamCommand, { type: "RecordWorkStartLost" }>;

export function fullStartLost({ effect, ending, outputEnd, ...told }: StartLost): StartLost {
  const signal = ending.kind === "signal" ? { signal: ending.signal.padEnd(MAX_SIGNAL_NAME_CHARS, "X") } : {};
  return {
    ...told,
    effect: EffectIdSchema.parse(effect.padEnd(ID_MAX_CHARS, "x")),
    ending: { ...ending, ...signal },
    ...(outputEnd === undefined ? {} : { outputEnd: outputEnd.padEnd(MAX_LOST_OUTPUT_END_CHARS, "x") }),
  };
}
