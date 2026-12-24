const STATES = ["planned", "running"] as const;
const KINDS = <const>["read", "absent"];
type State = (typeof STATES)[number];

export function isState(value: unknown): value is State {
  return STATES.some((state) => state === value);
}

export function length(value: unknown): number {
  return typeof value === "string" ? value.length : 0;
}

export const first = { status: "planned" } satisfies { status: State };
export const kinds = KINDS;

// Renaming an import or an export is not an assertion.
import { join as joinPath } from "node:path";

export { joinPath, length as sizeOf };
