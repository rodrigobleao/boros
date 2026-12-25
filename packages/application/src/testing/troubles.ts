import { TROUBLE_SUBJECT_OF_THE_DISK } from "../disk.ts";
import type { Troubles } from "../troubles.ts";

/** How the troubles of a runtime are named, whichever runtime it is. */
const RUNTIME_TROUBLES = "the runtime ";

const LOG_TROUBLES = "the log of the stream ";

type Telling = { readonly about: string; readonly wrong: readonly string[] };

/**
 * Troubles that are only written down, each telling in order as it was told. Every run that is
 * started tells of its runtime, and every pass of the work tells of the disk, so those tellings are
 * kept apart: a case about anything else reads `told` and does not see them.
 */
export class RecordedTroubles implements Troubles {
  readonly told: Telling[] = [];
  /** Every telling about a runtime. */
  readonly ofRuntimes: Telling[] = [];
  /** Every telling about the disk of the data folder. */
  readonly ofDisk: Telling[] = [];
  readonly ofLogs: Telling[] = [];

  tell(about: string, wrong: readonly string[]): void {
    if (about === TROUBLE_SUBJECT_OF_THE_DISK) this.ofDisk.push({ about, wrong });
    else if (about.startsWith(LOG_TROUBLES)) this.ofLogs.push({ about, wrong });
    else (about.startsWith(RUNTIME_TROUBLES) ? this.ofRuntimes : this.told).push({ about, wrong });
  }

  recorded(): void {}
}
