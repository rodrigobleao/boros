import type { Reading } from "../state/state.ts";

export function copySessionWhenLeft({ sessionLeft }: Pick<Reading, "sessionLeft">): { session?: string } {
  return sessionLeft === undefined ? {} : { session: sessionLeft };
}
