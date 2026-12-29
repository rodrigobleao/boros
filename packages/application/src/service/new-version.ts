import {
  type CommitId,
  isPartOfBorosChanged,
  type PartOfBoros,
  type StreamId,
  type StreamState,
} from "@boros/kernel";
import { type CommandResult, handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import { logOf } from "../log/log.ts";
import { saidBy, subjectThatEnded } from "../log/troubles.ts";
import type { Application, Origin } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { originOfProject } from "../queue/rehearse-stopped-queue.ts";

const TROUBLE_SUBJECT_OF_CODE_OF_BOROS = "the code of this boros";

type StartingBoros = Pick<
  Application,
  "store" | "clock" | "ids" | "policy" | "startConditions" | "projects" | "codeOfBoros" | "troubles"
>;

type ParkedState = Extract<StreamState, { readonly status: "parked" }>;
type MayHaveStopped = Pick<StreamState, "status"> & Partial<Pick<ParkedState, "causeLiesIn" | "borosCommit">>;

type StopByPartOfBoros = { readonly stoppedUnder: CommitId; readonly part: PartOfBoros };
type StreamStoppedByPart = StopByPartOfBoros & { readonly stream: StreamId; readonly origin: Origin };

function readStopUnderAnotherVersion(
  { causeLiesIn, borosCommit: stoppedUnder }: MayHaveStopped,
  running: CommitId,
): StopByPartOfBoros | undefined {
  if (causeLiesIn?.kind !== "boros") return undefined;
  if (stoppedUnder === undefined || stoppedUnder === running) return undefined;
  return { stoppedUnder, part: causeLiesIn.part };
}

function findStreamsStoppedByParts(
  app: StartingBoros,
  project: ProjectConfig,
  running: CommitId,
): Promise<StreamStoppedByPart[]> {
  const origin = originOfProject(project);
  return app.store.transaction(async (tx) => {
    const found: StreamStoppedByPart[] = [];
    for (const stream of await tx.streamsOf(origin)) {
      const { state } = await logOf(tx, stream, app.troubles);
      const stop = readStopUnderAnotherVersion(state, running);
      if (stop) found.push({ stream, origin, ...stop });
    }
    return found;
  });
}

async function readPathsKnownToHaveChanged(
  app: StartingBoros,
  stoppedUnder: CommitId,
  running: CommitId,
  wrong: string[],
): Promise<readonly string[]> {
  try {
    const changed = await app.codeOfBoros.pathsChangedInBoros(stoppedUnder, running);
    return changed.kind === "told" ? changed.paths : [];
  } catch (failure) {
    wrong.push(
      `What changed in boros between the commit ${stoppedUnder} and ${running}, which runs now, could not be read, and the streams that a part of boros stopped under the first one stay stopped until boros starts again. ${saidBy(failure)}`,
    );
    return [];
  }
}

function resumeStreamForNewVersion(
  app: StartingBoros,
  { stream, origin }: StreamStoppedByPart,
): Promise<CommandResult> {
  const command = { type: "ResumeStream", newVersionRuns: true } as const;
  return app.store.transaction((tx) =>
    handleCommand(app, tx, systemCommandMeta(app, origin), stream, command),
  );
}

export async function takeUpStreamsAfterNewVersion(app: StartingBoros): Promise<void> {
  const running = app.startConditions?.borosCommit;
  if (running === undefined) return;
  const stopped: StreamStoppedByPart[] = [];
  for (const project of app.projects.all()) {
    stopped.push(...(await findStreamsStoppedByParts(app, project, running)));
  }
  const wrong: string[] = [];
  for (const [stoppedUnder, streams] of Map.groupBy(stopped, (each) => each.stoppedUnder)) {
    const changedPaths = await readPathsKnownToHaveChanged(app, stoppedUnder, running, wrong);
    for (const each of streams.filter(({ part }) => isPartOfBorosChanged(part, changedPaths))) {
      await resumeStreamForNewVersion(app, each);
    }
  }
  app.troubles.tell(subjectThatEnded(TROUBLE_SUBJECT_OF_CODE_OF_BOROS), wrong);
}
