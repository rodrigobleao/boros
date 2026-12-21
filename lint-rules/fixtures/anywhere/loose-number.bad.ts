export function retryDelayMs(attempt: number): number {
  return attempt * 250; // expect: boros/no-loose-number
}

export function withTimeout(timeoutMs = 5000): number { // expect: boros/no-loose-number
  const graceMs = 300; // expect: boros/no-loose-number
  return timeoutMs + graceMs;
}

export const settings = { retries: 7 }; // expect: boros/no-loose-number

export function third(values: readonly number[]): number | undefined {
  return values[3]; // expect: boros/no-loose-number
}

export function mask(value: number): number {
  return value & 0xff; // expect: boros/no-loose-number
}

export function minutes(seconds: number): number {
  return seconds / 60; // expect: boros/no-loose-number
}
