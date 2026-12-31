import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { letOwnerRemoveFolder } from "../temporary-folder-of-job.ts";

export const FOLDER_OF_JOB = "/data/evidence/stream-1/round-1/1-tests";
export const NAME_OF_ITS_TEMPORARY_FOLDER = "boros-aa6eacb5ad2be70b";

export class TemporaryPlace {
  root = "";
  temporary = "";
  own = "";
  target = "";

  setUp(): void {
    this.root = mkdtempSync(join(tmpdir(), "boros-temporary-place-"));
    this.temporary = join(this.root, "temporary");
    this.own = join(this.temporary, NAME_OF_ITS_TEMPORARY_FOLDER);
    this.target = join(this.root, "of-someone-else");
    mkdirSync(this.temporary);
    this.leaveFolderWithFile(this.target);
    vi.stubEnv("TMPDIR", this.temporary);
  }

  leaveFolderWithFile(folder: string, mode = 0o750): void {
    mkdirSync(folder);
    writeFileSync(join(folder, "kept"), "as it was");
    chmodSync(folder, mode);
  }

  tearDown(): void {
    vi.unstubAllEnvs();
    letOwnerRemoveFolder(this.root);
    rmSync(this.root, { recursive: true, force: true });
  }
}

export function temporaryPlace(): TemporaryPlace {
  const place = new TemporaryPlace();
  beforeEach(() => place.setUp());
  afterEach(() => place.tearDown());
  return place;
}
