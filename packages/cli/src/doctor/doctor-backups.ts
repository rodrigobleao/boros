import { join } from "node:path";
import { countWithNoun, type Examinable, type Finding } from "@boros/application";
import { backupsOf } from "../backups/daily-backups.ts";
import { BACKUPS_FOLDER } from "../constants.ts";

const NO_BACKUP =
  "There is no backup of the database here yet: `boros serve` takes one each day, unless the policy's backup.keepCount is 0.";

/** An instant as a person reads it, and as the list of a backup says it. */
const instantOf = (ms: number) => new Date(ms).toISOString();

/**
 * The backups that `boros serve` takes of the database by itself, in the data folder: when the
 * newest was taken, as its list says, and which say they were taken later than now. It reads the
 * lists alone: it opens no database and makes no folder.
 */
export class BackupsCheckup implements Examinable {
  readonly about = "backups";
  private readonly dataDir: string;
  private readonly now: () => number;

  constructor(dataDir: string, now: () => number = Date.now) {
    this.dataDir = dataDir;
    this.now = now;
  }

  async examine(): Promise<Finding[]> {
    const about = { name: this.about, where: join(this.dataDir, BACKUPS_FOLDER) };
    const taken = backupsOf(this.dataDir);
    // Absent, not wrong: an installation that has not served for a day yet, or keeps none, has none.
    if (taken.length === 0) return [{ ...about, status: "absent", seen: NO_BACKUP }];
    const now = this.now();
    const sofar = taken.filter(({ madeAtMs }) => madeAtMs <= now);
    const ahead = taken.length - sofar.length;
    const kept = `the folder keeps ${countWithNoun(taken.length, "backup")}`;
    const newest = sofar.at(-1);
    const seen =
      newest === undefined
        ? `Every backup here says it was taken later than now, by a clock that was ahead, and ${kept}: \`boros serve\` takes a new one at its next look.`
        : `The newest backup of the database was taken at ${instantOf(newest.madeAtMs)}; ${kept}.${
            ahead === 0
              ? ""
              : ` Of those, ${countWithNoun(ahead, "backup")} ${ahead === 1 ? "says it was" : "say they were"} taken later than now, by a clock that was ahead.`
          }`;
    return [{ ...about, status: "ok", seen }];
  }
}
