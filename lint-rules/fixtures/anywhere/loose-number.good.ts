const RETRY_STEP_MS = 250;
const SECONDS_PER_MINUTE = 60;
const MS_PER_MINUTE = SECONDS_PER_MINUTE * 1_000;
const DEFAULT_TIMEOUT_MS: number = 5_000;
const LIMITS = { small: 80, large: 400 } as const;

export function retryDelayMs(attempt: number): number {
  return attempt * RETRY_STEP_MS;
}

export function withTimeout(timeoutMs = DEFAULT_TIMEOUT_MS): number {
  return timeoutMs + MS_PER_MINUTE + LIMITS.small;
}

export function firstAndNext(values: readonly number[]): number {
  return (values[0] ?? 0) + (values[1] ?? 0) + 2;
}

export function previous(index: number): number {
  return index - 1;
}
