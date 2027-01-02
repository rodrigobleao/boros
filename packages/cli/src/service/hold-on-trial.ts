import {
  type Application,
  type Closing,
  readWorkAsPassWould,
  saidBy,
  subjectThatMayWorkAgain,
} from "@boros/application";
import { type CommitId, MS_PER_SECOND } from "@boros/kernel";
import { EXIT_FAILED } from "../constants.ts";
import { shortCommitShown } from "../history/history-words.ts";
import type { Holder } from "../installation/instance-lock.ts";
import { findTrialThatHoldsVersion } from "../updates/held-version.ts";
import { firstPassFileWriter } from "./first-pass.ts";
import type { Ending } from "./watch.ts";

const LOOK_AT_TRIAL_EVERY_MS = MS_PER_SECOND;

const SUBJECT_OF_TRIAL = subjectThatMayWorkAgain("the trial of this version");
const SUBJECT_OF_HELD_WORK = subjectThatMayWorkAgain("the work that a version on trial reads");

export type VersionOnHold = {
  readonly app: Pick<Application, "policy" | "store" | "troubles">;
  readonly closing: Closing;
  readonly running: CommitId;
  readonly dataDir: string;
  readonly holder: Holder;
  readonly ending: Ending;
  readonly waitForNextLook: (ms: number) => Promise<boolean>;
};

function isTrialStillOpen({ app, running, dataDir }: VersionOnHold): boolean {
  const wrong: string[] = [];
  let isHeld = true;
  try {
    isHeld = findTrialThatHoldsVersion(running, dataDir) !== undefined;
  } catch (failure) {
    wrong.push(`This version goes on taking no order and starting no work. ${saidBy(failure)}`);
  }
  app.troubles.tell(SUBJECT_OF_TRIAL, wrong);
  return isHeld;
}

async function readWorkOrTellWhyNot({ app }: VersionOnHold): Promise<boolean> {
  const wrong: string[] = [];
  try {
    await readWorkAsPassWould(app);
  } catch (failure) {
    wrong.push(
      `This version is on trial and could not read the work that waits, so it has not proved itself, and it reads it again: ${saidBy(failure)}`,
    );
  }
  app.troubles.tell(SUBJECT_OF_HELD_WORK, wrong);
  return wrong.length === 0;
}

async function holdUntilTrialCloses(version: VersionOnHold): Promise<boolean> {
  const { app, closing, running, dataDir, holder, ending, waitForNextLook } = version;
  const commit = shortCommitShown(running);
  const writeProofOnce = firstPassFileWriter(app.troubles, dataDir, holder);
  let isWorkRead = false;
  ending.say(
    `boros: commit ${commit} is on trial and changed the tables of the database: until it proved itself it answers readings, takes no order and starts no work`,
  );
  do {
    if (!isTrialStillOpen(version)) {
      ending.say(`boros: the trial of commit ${commit} is closed: it takes orders and works from now on`);
      return true;
    }
    isWorkRead ||= await readWorkOrTellWhyNot(version);
    if (isWorkRead && !closing.hasBegun()) writeProofOnce();
  } while (await waitForNextLook(LOOK_AT_TRIAL_EVERY_MS));
  return false;
}

export async function workOnceTrialCloses(
  version: VersionOnHold,
  startWork: () => Promise<void>,
): Promise<void> {
  if (!(await holdUntilTrialCloses(version))) return;
  try {
    await startWork();
  } catch (failure) {
    if (version.closing.hasBegun()) throw failure;
    version.ending.say(
      `boros: the work failed once the trial was closed: ${saidBy(failure)}; ending so that the service starts boros again`,
    );
    version.ending.end(EXIT_FAILED);
  }
}
