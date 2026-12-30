export function startMeasuringTimeTaken(): () => number {
  // why: a time read from the clock of the machine jumps when that clock is set; held by "is the time that passed, also when the time of the machine is set meanwhile"
  const startedAtMs = performance.now();
  return () => Math.round(performance.now() - startedAtMs);
}
