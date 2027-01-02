import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";

const NAME_OF_TEMPORARY_FOLDER_OF_JOB = /^boros-[0-9a-f]{16}$/;

export function useTemporaryFolderInside(folder: string): string {
  const temporary = join(folder, "temporary");
  mkdirSync(temporary);
  vi.stubEnv("TMPDIR", temporary);
  return temporary;
}

export function listTemporaryFoldersOfJobs(temporary: string): string[] {
  return readdirSync(temporary).filter((name) => NAME_OF_TEMPORARY_FOLDER_OF_JOB.test(name));
}
