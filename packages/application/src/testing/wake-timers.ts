import type { WakeTimer } from "../service/run.ts";
import type { HandClock } from "./clocks.ts";

type RunningTimer = { readonly endsAt: number; readonly end: () => void };

export function handWakeTimers(clock: HandClock) {
  const startedForMs: number[] = [];
  const running = new Set<RunningTimer>();
  const startWakeTimer = (ms: number): WakeTimer => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const timer = { endsAt: clock.now() + ms, end: resolve };
    startedForMs.push(ms);
    running.add(timer);
    return { ended: promise, clear: () => running.delete(timer) };
  };
  const letTimePass = (ms: number) => {
    clock.advance(ms);
    for (const timer of running) if (timer.endsAt <= clock.now()) timer.end();
  };
  return { startWakeTimer, letTimePass, startedForMs, running };
}
