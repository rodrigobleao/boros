import type { TriedMendWent } from "../plan/short-mend.ts";
import type { Policy } from "../policy/policy.ts";
import type { GateRefusal } from "../state/commands.ts";
import type { StateIn } from "../state/decision.ts";
import type { StreamEvent } from "../state/events.ts";
import { isOwedRoundAwaited } from "../state/evolution.ts";
import { isRoundOwed, type Progress } from "../state/progress.ts";

type JudgedOnceCommitted = StateIn<"checking" | "reverifying" | "proving">;

function isRoundThatPaysDebt(state: JudgedOnceCommitted): boolean {
  if (state.status === "reverifying") return state.awaits === "checks" && isRoundOwed(state);
  return isOwedRoundAwaited(state);
}

export function sayHowMendOfRefusalGoes(
  state: JudgedOnceCommitted,
  { unnoticedChanges }: Pick<GateRefusal, "unnoticedChanges">,
  { gates: { shortMendLines: limit } }: Pick<Policy, "gates">,
): StreamEvent[] {
  if (isRoundThatPaysDebt(state)) {
    return [{ type: "MendWent", way: { kind: "whole", why: { kind: "round_owed" } } }];
  }
  const { status, head: commit } = state;
  if (status === "proving" || unnoticedChanges === undefined) return [];
  if (limit === 0) return [{ type: "MendWent", way: { kind: "whole", why: { kind: "turned_off" } } }];
  switch (unnoticedChanges.kind) {
    case "lines": {
      const { lines } = unnoticedChanges;
      if (lines.length <= limit) return [{ type: "ShortMendOpened", commit, lines }];
      const why = { kind: "too_many_lines", count: lines.length, limit } as const;
      return [{ type: "MendWent", way: { kind: "whole", why } }];
    }
    case "too_many_lines": {
      const why = { kind: "too_many_lines", count: unnoticedChanges.count, limit } as const;
      return [{ type: "MendWent", way: { kind: "whole", why } }];
    }
    case "not_alone":
    case "unreadable":
      return [{ type: "MendWent", way: { kind: "whole", why: { kind: unnoticedChanges.kind } } }];
  }
}

export function recordHowOpenMendWent(
  { openMend }: Pick<Progress, "openMend">,
  way: TriedMendWent | undefined,
): StreamEvent[] {
  return openMend === undefined || way === undefined ? [] : [{ type: "MendWent", way }];
}
