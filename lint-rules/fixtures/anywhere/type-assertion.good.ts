const STATES = ["planned", "running"] as const;
type State = (typeof STATES)[number];

export function isState(value: unknown): value is State {
  return STATES.some((state) => state === value);
}

export function length(value: unknown): number {
  return typeof value === "string" ? value.length : 0;
}

export const first = { status: "planned" } satisfies { status: State };

// Renaming an import or an export is not an assertion.
import { join as joinPath } from "node:path";

export { joinPath, length as sizeOf };
