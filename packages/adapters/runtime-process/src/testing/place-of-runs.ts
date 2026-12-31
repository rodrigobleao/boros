import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { EffectRef, RunRequest, Troubles } from "@boros/application";
import { runRequest } from "@boros/application/testing";
import { type JobCommand, letOwnerRemoveFolder, nodeJob, temporaryFolderOfJob } from "@boros/jobs";
import { StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { ProcessRuntime } from "../process-runtime.ts";
import { noteOfRun, TARGET_OF_LINK } from "./notes-of-run.ts";

const SHORT_ON_EVERY_SYSTEM = "/tmp";
const POLL_MS = 50;
const WAIT = { timeout: 20_000, interval: 25 };

const pathOfScript = (name: string) => fileURLToPath(new URL(name, import.meta.url));

export const RUNNER = pathOfScript("./runner.ts");
export const RUNNER_OF_OLDER_BOROS = pathOfScript("./old-runner.ts");
export const DEAF_JOB = pathOfScript("./deaf-job.ts");

type PartsOfRuntime = {
  readonly dataFolder?: string;
  readonly runner?: (dir: string) => JobCommand;
  readonly troubles?: Troubles;
};

type PartsOfRun = { readonly id?: string; readonly stream?: string; readonly timeoutMs?: number };

export class PlaceOfRuns {
  root = "";
  temporary = "";
  private workspaces = 0;

  setUp(): void {
    this.root = mkdtempSync(join(tmpdir(), "boros-place-of-runs-"));
    this.temporary = mkdtempSync(join(SHORT_ON_EVERY_SYSTEM, "b-"));
    vi.stubEnv("TMPDIR", this.temporary);
  }

  tearDown(): void {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    for (const folder of [this.root, this.temporary]) {
      letOwnerRemoveFolder(folder);
      rmSync(folder, { recursive: true, force: true });
    }
  }

  borosStartedAgain({ dataFolder = this.root, runner, troubles }: PartsOfRuntime = {}): ProcessRuntime {
    const runRunner = (dir: string) => nodeJob(RUNNER, [dir]);
    return new ProcessRuntime(join(dataFolder, "runs"), runner ?? runRunner, POLL_MS, troubles);
  }

  askFor(instructions: string, { id, stream = "stream-1", timeoutMs = 30_000 }: PartsOfRun = {}): RunRequest {
    this.workspaces += 1;
    const path = join(this.root, `workspace-${this.workspaces}`);
    mkdirSync(join(path, TARGET_OF_LINK), { recursive: true });
    writeFileSync(join(path, TARGET_OF_LINK, "kept"), "as it was");
    const limits = { costUsd: 1, timeoutMs };
    const request = runRequest({ path, id: id ?? `run-${this.workspaces}`, instructions, limits });
    return { ...request, run: { ...request.run, stream: StreamIdSchema.parse(stream) } };
  }

  temporaryFolderOf(run: EffectRef): string {
    return temporaryFolderOfJob(this.borosStartedAgain().folderOfRun(run));
  }

  leaveTemporaryFolderOf(run: EffectRef): void {
    const closed = join(this.temporaryFolderOf(run), "closed");
    mkdirSync(closed, { recursive: true });
    writeFileSync(join(closed, "draft"), "of a dead boros");
    chmodSync(closed, 0o500);
  }

  leftInTemporaryFolder(): string[] {
    return readdirSync(this.temporary);
  }

  async waitForNote(asked: RunRequest, name: string): Promise<string> {
    const note = noteOfRun(asked, name);
    await expect.poll(() => existsSync(note), WAIT).toBe(true);
    return note;
  }
}

export function placeOfRuns(): PlaceOfRuns {
  const place = new PlaceOfRuns();
  beforeEach(() => place.setUp());
  afterEach(() => place.tearDown());
  return place;
}

export function refusalOfTemporaryFolder(path: string, whatIsThere: string): string {
  return `${path} is the place of the temporary folder of a run, and what is there is ${whatIsThere}. boros left it as it is: see whose it is and take it away.`;
}

export function troubleOfTemporaryFolder({ id, stream }: EffectRef, why: string) {
  return {
    about: `the temporary folder of the run ${id} of the stream ${stream}`,
    wrong: [`The temporary folder of the run ${id} of the stream ${stream} was not removed: ${why}`],
  };
}
