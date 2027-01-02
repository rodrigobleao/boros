import type { CommitId, Instant } from "@boros/kernel";
import type { LastGoodPass, StandingOfRunningVersion, VitalSigns } from "../installation/vital-signs.ts";

export class FakeVitalSigns implements VitalSigns {
  atWork = false;
  lastPassEndedWellAt: Instant | undefined;
  backupsTakenAt: Instant[] = [];
  readonly standings = new Map<CommitId, StandingOfRunningVersion>();
  readonly failing: Partial<Record<keyof VitalSigns, string>> = {};

  private failIfTold(reading: keyof VitalSigns): void {
    const why = this.failing[reading];
    if (why !== undefined) throw new Error(why);
  }

  async isBorosAtWork(): Promise<boolean> {
    this.failIfTold("isBorosAtWork");
    return this.atWork;
  }

  async whenLastPassEndedWell(): Promise<LastGoodPass> {
    this.failIfTold("whenLastPassEndedWell");
    const endedWellAt = this.lastPassEndedWellAt;
    return endedWellAt === undefined ? { kind: "none" } : { kind: "ended", endedWellAt };
  }

  async whenNewestBackupWasTaken(now: Instant): Promise<Instant | undefined> {
    this.failIfTold("whenNewestBackupWasTaken");
    const [newest] = this.backupsTakenAt
      .filter((takenAt) => takenAt <= now)
      .toSorted((one, other) => other - one);
    return newest;
  }

  async findStandingOfRunningVersion(running: CommitId): Promise<StandingOfRunningVersion> {
    this.failIfTold("findStandingOfRunningVersion");
    return this.standings.get(running) ?? { kind: "nothingAgainstIt" };
  }
}
