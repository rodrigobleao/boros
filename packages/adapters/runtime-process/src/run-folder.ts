import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { type EffectRef, type RunRequest, RunRequestSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";

export function runsNamedByFolder(runsDir: string, folder: string): EffectRef[] {
  const [streamName, runName] = relative(runsDir, folder).split(sep);
  const stream = StreamIdSchema.safeParse(streamName);
  const id = EffectIdSchema.safeParse(runName);
  return stream.success && id.success ? [{ stream: stream.data, id: id.data }] : [];
}

export function writeRequestAllAtOnce(path: string, request: RunRequest): void {
  const draft = `${path}.tmp`;
  writeFileSync(draft, JSON.stringify(request));
  renameSync(draft, path);
}

export function readRequest(path: string): RunRequest {
  return RunRequestSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}
