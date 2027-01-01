import { readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { ContainerRunSchema, dockerArgsFor } from "../command-line.ts";

export function replaceByLinkTo(target: string, path: string): void {
  rmSync(path, { recursive: true, force: true });
  symlinkSync(target, path);
}

export function readArgumentsGivenToDocker(folderOfJob: string): string[] {
  const run: unknown = JSON.parse(readFileSync(join(folderOfJob, "container.json"), "utf8"));
  return dockerArgsFor(ContainerRunSchema.parse(run));
}
