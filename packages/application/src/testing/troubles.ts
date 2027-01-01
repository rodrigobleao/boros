import { TROUBLE_SUBJECT_OF_A_MODEL } from "../agent/missing-model.ts";
import { TROUBLE_SUBJECT_OF_THE_DISK } from "../installation/disk.ts";
import { TROUBLE_SUBJECT_OF_PROCESSES_LEFT } from "../installation/processes-left.ts";
import {
  HearersOfTroubles,
  type HearTelling,
  type SubjectOfTrouble,
  type TroublesOfBoros,
} from "../log/troubles.ts";
import { TROUBLE_SUBJECT_OF_A_SILENT_FORGE } from "../notifications/silent-forge.ts";

/** How the troubles of a runtime are named, whichever runtime it is. */
const RUNTIME_TROUBLES = "the runtime ";

const TROUBLES_OF_QUEUE = /^(?:the notice of )?the queue of the project /;

const TROUBLES_OF_DRAINS = "the notice of the drain of ";

const TROUBLES_OF_LOGS = "the log of the stream ";

const TROUBLES_OF_TEMPORARY_FOLDERS = "the temporary folder of the run ";

type Telling = { readonly about: string; readonly wrong: readonly string[] };

/**
 * Troubles that are only written down, each telling in order as it was told. Every run that is
 * started tells of its runtime, and every pass of the work tells of the disk, so those tellings are
 * kept apart: a case about anything else reads `told` and does not see them.
 */
export class RecordedTroubles implements TroublesOfBoros {
  /** Every telling about anything but a runtime or the disk. */
  readonly told: Telling[] = [];
  /** Every telling about a runtime. */
  readonly ofRuntimes: Telling[] = [];
  /** Every telling about the disk of the data folder. */
  readonly ofDisk: Telling[] = [];
  readonly ofQueues: Telling[] = [];
  readonly ofDrains: Telling[] = [];
  readonly ofProcessesLeft: Telling[] = [];
  readonly ofModels: Telling[] = [];
  readonly ofSilentForges: Telling[] = [];
  readonly ofLogsThatRead: Telling[] = [];
  readonly ofTemporaryFoldersGone: Telling[] = [];
  readonly kindOfEachSubject = new Map<string, SubjectOfTrouble["kind"]>();
  private readonly everyTelling: Telling[] = [];
  private readonly hearers = new HearersOfTroubles();

  private tellingsOfKind(about: string, isAllWell: boolean): Telling[] {
    if (about === TROUBLE_SUBJECT_OF_THE_DISK) return this.ofDisk;
    if (TROUBLES_OF_QUEUE.test(about)) return this.ofQueues;
    if (about.startsWith(TROUBLES_OF_DRAINS)) return this.ofDrains;
    if (about.startsWith(TROUBLE_SUBJECT_OF_PROCESSES_LEFT)) return this.ofProcessesLeft;
    if (about.startsWith(TROUBLE_SUBJECT_OF_A_MODEL)) return this.ofModels;
    if (about.startsWith(TROUBLE_SUBJECT_OF_A_SILENT_FORGE)) return this.ofSilentForges;
    if (isAllWell && about.startsWith(TROUBLES_OF_LOGS)) return this.ofLogsThatRead;
    if (isAllWell && about.startsWith(TROUBLES_OF_TEMPORARY_FOLDERS)) return this.ofTemporaryFoldersGone;
    return about.startsWith(RUNTIME_TROUBLES) ? this.ofRuntimes : this.told;
  }

  lastToldOf(about: string): readonly string[] | undefined {
    return this.everyTelling.findLast((telling) => telling.about === about)?.wrong;
  }

  hearEachTelling(hear: HearTelling): () => void {
    return this.hearers.addHearer(hear);
  }

  tell({ kind, about }: SubjectOfTrouble, wrong: readonly string[]): void {
    this.kindOfEachSubject.set(about, kind);
    this.everyTelling.push({ about, wrong });
    this.tellingsOfKind(about, wrong.length === 0).push({ about, wrong });
    this.hearers.passOnTelling({ kind, about }, wrong);
  }
}
