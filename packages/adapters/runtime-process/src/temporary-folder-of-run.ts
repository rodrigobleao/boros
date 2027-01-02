import { resolve } from "node:path";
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
import { runsNamedByFolder } from "./run-folder.ts";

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

export async function removeTemporaryFoldersOfEndedRuns(
  runsDir: string,
  foldersOfRuns: readonly string[],
  troubles: Troubles | undefined,
): Promise<void> {
  for (const folder of foldersOfRuns) {
    // why: the name of a temporary folder comes from the whole path of the folder of its run, and a data folder may be given by a relative one; held by "are taken away when the data folder is given by a relative path"
    const dir = resolve(folder);
    for (const run of runsNamedByFolder(runsDir, folder))
      await removeTemporaryFolderOfEndedRun({ run, dir, troubles });
  }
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
