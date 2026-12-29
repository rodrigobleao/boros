import { TROUBLE_SUBJECT_OF_A_MODEL } from "../agent/missing-model.ts";
import { TROUBLE_SUBJECT_OF_THE_DISK } from "../installation/disk.ts";
import { TROUBLE_SUBJECT_OF_PROCESSES_LEFT } from "../installation/processes-left.ts";
import type { Troubles } from "../log/troubles.ts";

/** How the troubles of a runtime are named, whichever runtime it is. */
const RUNTIME_TROUBLES = "the runtime ";

const TROUBLES_OF_QUEUE = /^(?:the notice of )?the queue of the project /;

type Telling = { readonly about: string; readonly wrong: readonly string[] };

/**
 * Troubles that are only written down, each telling in order as it was told. Every run that is
 * started tells of its runtime, and every pass of the work tells of the disk, so those tellings are
 * kept apart: a case about anything else reads `told` and does not see them.
 */
export class RecordedTroubles implements Troubles {
  /** Every telling about anything but a runtime or the disk. */
  readonly told: Telling[] = [];
  /** Every telling about a runtime. */
  readonly ofRuntimes: Telling[] = [];
  /** Every telling about the disk of the data folder. */
  readonly ofDisk: Telling[] = [];
  readonly ofQueues: Telling[] = [];
  readonly ofProcessesLeft: Telling[] = [];
  readonly ofModels: Telling[] = [];

  private tellingsOfKind(about: string): Telling[] {
    if (about === TROUBLE_SUBJECT_OF_THE_DISK) return this.ofDisk;
    if (TROUBLES_OF_QUEUE.test(about)) return this.ofQueues;
    if (about.startsWith(TROUBLE_SUBJECT_OF_PROCESSES_LEFT)) return this.ofProcessesLeft;
    if (about.startsWith(TROUBLE_SUBJECT_OF_A_MODEL)) return this.ofModels;
    return about.startsWith(RUNTIME_TROUBLES) ? this.ofRuntimes : this.told;
  }

  lastToldOf(about: string): readonly string[] | undefined {
    return this.tellingsOfKind(about).findLast((telling) => telling.about === about)?.wrong;
  }

  tell(about: string, wrong: readonly string[]): void {
    this.tellingsOfKind(about).push({ about, wrong });
  }
}
