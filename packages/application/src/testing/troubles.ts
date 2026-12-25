import { TROUBLE_SUBJECT_OF_THE_DISK } from "../disk.ts";
import type { Troubles } from "../troubles.ts";

/** How the troubles of a runtime are named, whichever runtime it is. */
const RUNTIME_TROUBLES = "the runtime ";

const LOG_TROUBLES = "the log of the stream ";

type Telling = { readonly about: string; readonly wrong: readonly string[] };

export class RecordedTroubles implements Troubles {
  readonly told: Telling[] = [];
  /** Every telling about a runtime. */
  readonly ofRuntimes: Telling[] = [];
  /** Every telling about the disk of the data folder. */
  readonly ofDisk: Telling[] = [];
  readonly ofLogs: Telling[] = [];

  // why: every run, every pass of the work and every reading of a log tell of a runtime, the disk or a log, which a case about anything else must not see in `told`; held by "keeps apart what runs, passes and readings of logs tell, from what a case about anything else reads"
  tell(about: string, wrong: readonly string[]): void {
    if (about === TROUBLE_SUBJECT_OF_THE_DISK) this.ofDisk.push({ about, wrong });
    else if (about.startsWith(LOG_TROUBLES)) this.ofLogs.push({ about, wrong });
    else (about.startsWith(RUNTIME_TROUBLES) ? this.ofRuntimes : this.told).push({ about, wrong });
  }

  everyTellingKept(): void {}
}
