import type { GatePurpose, PurposeReachingRemote } from "../plan/plan.ts";
import {
  isOwedRoundAwaited,
  isUnheldRoundAwaited,
  isUnheldRoundBesideChecks,
  type StateIn,
} from "../state/evolution.ts";
import type { Asked } from "../state/progress.ts";
import type { StreamState } from "../state/state.ts";
import type { Wanted } from "./effects.ts";

function askForGates(after: StreamState, purpose: GatePurpose): Wanted {
  const isMendOpen = after.status === "verifying" && after.openMend !== undefined;
  return { kind: "RunGates", purpose, ...(isMendOpen ? { mendOpen: true } : {}) };
}

export function roundAskedAgain(after: StreamState, purpose: GatePurpose): Wanted[] {
  if (purpose !== "change") return [askForGates(after, purpose)];
  return [{ kind: "AwaitChecks", purpose, ...(isOwedRoundAwaited(after) ? { roundOwed: true } : {}) }];
}

export function partOfRoundAwaited(
  after: StateIn<"verifying" | "reverifying">,
  purpose: PurposeReachingRemote,
): Wanted[] {
  return [after.awaits === "checks" ? { kind: "AwaitChecks", purpose } : askForGates(after, purpose)];
}

export function unheldRoundBesideChecks(after: StateIn<"reverifying">): Wanted[] {
  return isUnheldRoundAwaited(after) ? roundAskedAgain(after, "entry") : [];
}

export function numberOfAskFor(after: StreamState & Asked, { kind }: Wanted): number {
  return kind === "RunGates" && isUnheldRoundBesideChecks(after) ? after.unheld.ask : after.ask;
}

export function partOfRoundAskedAgain(after: StreamState, purpose: GatePurpose): Wanted[] {
  return after.status === "reverifying" && purpose === "integration"
    ? partOfRoundAwaited(after, purpose)
    : roundAskedAgain(after, purpose);
}
