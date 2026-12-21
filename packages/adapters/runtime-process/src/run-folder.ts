import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { type RunRequest, RunRequestSchema } from "@boros/application";

/** Writes what was asked of a run so that its process reads all of it or finds nothing. */
export function writeRequest(path: string, request: RunRequest): void {
  const draft = `${path}.tmp`;
  writeFileSync(draft, JSON.stringify(request));
  renameSync(draft, path);
}

export function readRequest(path: string): RunRequest {
  return RunRequestSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}
