import { join } from "node:path";
import { PROCESS_LOOK_INTERVAL_MS, PROCESSES_FILE } from "./constants.ts";
import { type JobRecord, writeWhole } from "./job-files.ts";
import { processesStartedByLeader } from "./job-processes.ts";
import { listLivingProcesses, listLivingProcessesAndBlock } from "./machine-processes.ts";
import type { LivingProcess } from "./process-rows.ts";

export class LeaderLooks {
  private readonly dir: string;
  private readonly leader: JobRecord;
  private readonly tell: (text: string) => void;
  private listed: readonly JobRecord[] = [];
  private written = JSON.stringify(this.listed);
  private failureTold = "";

  constructor(dir: string, leader: JobRecord, tell: (text: string) => void) {
    this.dir = dir;
    this.leader = leader;
    this.tell = tell;
  }

  lookAtEachInterval(): void {
    setTimeout(() => void this.lookAndWaitForNext(), PROCESS_LOOK_INTERVAL_MS).unref();
  }

  lookAndBlock(): void {
    try {
      this.keepList(listLivingProcessesAndBlock());
    } catch (error) {
      this.tellFailure(error);
    }
  }

  private async lookAndWaitForNext(): Promise<void> {
    try {
      this.keepList(await listLivingProcesses());
    } catch (error) {
      this.tellFailure(error);
    }
    this.lookAtEachInterval();
  }

  private keepList(living: readonly LivingProcess[]): void {
    this.listed = processesStartedByLeader(living, this.leader, this.listed);
    const list = JSON.stringify(this.listed);
    if (list !== this.written) writeWhole(join(this.dir, PROCESSES_FILE), this.listed);
    this.written = list;
    this.failureTold = "";
  }

  private tellFailure(error: unknown): void {
    const failure = String(error);
    if (failure === this.failureTold) return;
    try {
      this.tell(`boros did not see every process of this job, and looks again: ${failure}\n`);
      this.failureTold = failure;
    } catch {
      this.failureTold = "";
    }
  }
}
