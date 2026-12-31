import {
  type EffectRef,
  type SubjectOfTrouble,
  saidBy,
  subjectThatEnded,
  type Troubles,
} from "@boros/application";
import {
  type JobCommand,
  makeEmptyTemporaryFolderOfJob,
  removeTemporaryFolderOfEndedJob,
  removeTemporaryFolderOfJob,
  startJob,
  temporaryFolderOfJob,
} from "@boros/jobs";

const WHOSE_FOLDER = "a run";
const START_OF_FAILURE_TO_SPAWN = "spawn ";

export type FolderOfRun = {
  readonly run: EffectRef;
  readonly dir: string;
  readonly troubles: Troubles | undefined;
};

function subjectOfTemporaryFolder(run: EffectRef): SubjectOfTrouble {
  return subjectThatEnded(`the temporary folder of the run ${run.id} of the stream ${run.stream}`);
}

async function tellWhetherFolderWasRemoved(
  { run, troubles }: FolderOfRun,
  removal: () => Promise<void> | void,
): Promise<void> {
  const subject = subjectOfTemporaryFolder(run);
  try {
    await removal();
  } catch (failure) {
    troubles?.tell(subject, [
      `The temporary folder of the run ${run.id} of the stream ${run.stream} was not removed: ${saidBy(failure)}`,
    ]);
    return;
  }
  troubles?.tell(subject, []);
}

export function removeTemporaryFolderOfEndedRun(ended: FolderOfRun): Promise<void> {
  return tellWhetherFolderWasRemoved(ended, () => removeTemporaryFolderOfEndedJob(ended.dir, WHOSE_FOLDER));
}

function removeTemporaryFolderOfUnspawnedRun(unspawned: FolderOfRun): Promise<void> {
  return tellWhetherFolderWasRemoved(unspawned, () =>
    removeTemporaryFolderOfJob(unspawned.dir, WHOSE_FOLDER),
  );
}

export async function startRunInOwnTemporaryFolder(
  starting: FolderOfRun,
  command: JobCommand,
): Promise<void> {
  const { dir } = starting;
  try {
    await startJob(dir, {
      ...command,
      env: { ...(command.env ?? process.env), TMPDIR: temporaryFolderOfJob(dir) },
      makeFolderReady: () => makeEmptyTemporaryFolderOfJob(dir, WHOSE_FOLDER),
    });
  } catch (failure) {
    // why: a job whose program was never spawned is told as starting for a minute, and its folder would stay; held by "is gone when the program of the run cannot be started"
    if (saidBy(failure).startsWith(START_OF_FAILURE_TO_SPAWN))
      await removeTemporaryFolderOfUnspawnedRun(starting);
    else await removeTemporaryFolderOfEndedRun(starting);
    throw failure;
  }
}
