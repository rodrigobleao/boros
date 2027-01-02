import { ABSENT, evolve, type Hold, isOver, type StreamState } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import type { Days } from "../readings/signal.ts";
import { REASONS_NOBODY_WAITED_OVER } from "../reports/signals-of-parks.ts";

type Occupation = { readonly kind: "works" } | { readonly kind: "waits"; readonly awaited: string };

type Stretch = { readonly from: number; readonly to: number; readonly occupation: Occupation | undefined };

export type TimesOfStream = {
  readonly workedMs: number;
  readonly waitedMs: Readonly<Record<string, number>>;
};

const WORKS: Occupation = { kind: "works" };

const waitsFor = (awaited: string): Occupation => ({ kind: "waits", awaited });

function tellWhatStreamDoes(state: StreamState): Occupation | undefined {
  if (state.status === "parked" && !REASONS_NOBODY_WAITED_OVER.has(state.reason))
    return waitsFor(`parked as ${state.reason}`);
  if (isOver(state)) return undefined;
  switch (state.status) {
    case "queued":
    case "ready":
      return waitsFor("its turn to start");
    case "integrating":
      return waitsFor("its turn to enter the trunk");
    case "checking":
      return waitsFor("the checks at the remote");
    case "verifying":
    case "reverifying":
      return state.awaits === "checks" ? waitsFor("the checks at the remote") : WORKS;
    default:
      return WORKS;
  }
}

function findHoldOfStream(state: StreamState): Hold | undefined {
  const held: { readonly status: string; readonly hold?: Hold | undefined } = state;
  return held.hold;
}

function divideAtEndOfHold(state: StreamState, from: number, to: number): Stretch[] {
  const heldUntil = Math.min(Math.max(findHoldOfStream(state)?.until ?? from, from), to);
  return [
    { from, to: heldUntil, occupation: waitsFor("a runtime on hold") },
    { from: heldUntil, to, occupation: tellWhatStreamDoes(state) },
  ];
}

function listStretches(history: readonly StoredEvent[], until: number): Stretch[] {
  let state = ABSENT;
  return history.flatMap(({ body, meta }, index) => {
    state = evolve(state, body);
    return divideAtEndOfHold(state, meta.occurredAt, history[index + 1]?.meta.occurredAt ?? until);
  });
}

export function measureTimesOfStream(history: readonly StoredEvent[], { since, until }: Days): TimesOfStream {
  let workedMs = 0;
  const waitedMs: Record<string, number> = {};
  for (const { from, to, occupation } of listStretches(history, until)) {
    const lastedMs = Math.min(to, until) - Math.max(from, since);
    if (lastedMs <= 0 || occupation === undefined) continue;
    if (occupation.kind === "works") workedMs += lastedMs;
    if (occupation.kind === "waits")
      waitedMs[occupation.awaited] = (waitedMs[occupation.awaited] ?? 0) + lastedMs;
  }
  return { workedMs, waitedMs };
}
