import type { Policy } from "../policy/policy.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import type { StreamCommand } from "../state/commands.ts";
import type { WhyTriedNow } from "../state/outside-tries.ts";
import type { StreamState } from "../state/state.ts";

export const WHYS_TRIED_NOW: readonly [WhyTriedNow, WhyTriedNow, WhyTriedNow] = [
  { kind: "wait_over" },
  { kind: "gone_on_trunk" },
  { kind: "gone_on_stream", stream: StreamIdSchema.parse("passed-the-gate") },
];

export function outsideTryAt(turn: number): StreamCommand {
  const because = WHYS_TRIED_NOW[turn % WHYS_TRIED_NOW.length] ?? WHYS_TRIED_NOW[0];
  return { type: "ResumeStream", outsideTryBecause: because };
}

export function outsideTryWhileParked(state: StreamState, turn: number): StreamCommand[] {
  if (state.status !== "parked" || state.reason !== "blocked_outside") return [];
  return [outsideTryAt(turn), outsideTryAt(turn), outsideTryAt(turn)];
}

export function chooseOutsideTriesFrom({ afterMinutes }: Policy["revisit"]): Policy["outsideTries"] {
  return { times: afterMinutes % 11, firstWaitMinutes: afterMinutes, maxWaitMinutes: 1_440 };
}
