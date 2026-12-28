import { rm } from "node:fs/promises";
import { type Application, type MoveOfRuntime, recordRefusedUpdate, saidBy } from "@boros/application";
import { type CommitId, failedWith } from "@boros/kernel";
import { EXIT_OK } from "../constants.ts";
import { visibleLinesPrinted } from "../history/history.ts";
import { shortCommitShown } from "../history/history-words.ts";
import { flagsThatNameInstallation, type InstallationNamed } from "../installation/installation-flags.ts";
import { type Holder, workingIn } from "../installation/instance-lock.ts";
import { killUnlessEndedInTime } from "../installation/stop.ts";
import { runProgramWithinTimeLimit } from "../shared/limited-command.ts";
import { commitOf } from "./commit.ts";
import { commandLineOfVersionIn, renameFoldersOrPutThemBack, versionsKeptBeside } from "./runtime-folders.ts";
import { RUNTIME_OF_THIS_BOROS, type RuntimeOfBoros } from "./self-updates.ts";
import { findLastAnswerOfDoctor } from "./update-rehearsal.ts";

const GONE_CODE = "ESRCH";

function refuseToPutBack(why: string): never {
  throw new Error(`nothing was put back: ${why}`);
}

async function readLastMoveOfRuntime({
  store,
}: Pick<Application, "store">): Promise<MoveOfRuntime | undefined> {
  const records = await store.transaction((tx) => tx.installationRecords());
  return records.findLast((record) => record.kind === "runtimeMoved");
}

function refuseUnlessFolderIsAt(folder: string, commit: CommitId, whatMoveDid: "put" | "kept"): void {
  const found = commitOf(folder);
  if (found === commit) return;
  const there = found === undefined ? "no commit that git can read" : `commit ${shortCommitShown(found)}`;
  refuseToPutBack(
    `the last recorded move ${whatMoveDid} commit ${shortCommitShown(commit)} in ${folder}, where there is ${there} now`,
  );
}

function refuseUnlessMoveStillHolds({ left, taken }: MoveOfRuntime, folder: string): void {
  if (commitOf(folder) === left)
    refuseToPutBack(
      `${folder} is at commit ${shortCommitShown(left)} already, the one that the last recorded move left`,
    );
  refuseUnlessFolderIsAt(folder, taken, "put");
  refuseUnlessFolderIsAt(versionsKeptBeside(folder).previous, left, "kept");
}

function describeWhatDoctorFoundWrong(output: string): string {
  const findings = findLastAnswerOfDoctor(output)?.findings ?? [];
  const wrong = findings
    .filter(({ status }) => status === "wrong")
    .map(({ name, project, seen, said = "" }) => {
      const label = project === undefined ? name : `${name} (${project})`;
      return `${label}: ${seen}\n${said}`;
    });
  return visibleLinesPrinted(wrong.length === 0 ? output : wrong.join("\n")).join("\n");
}

async function refuseUnlessPreviousVersionCanWork(
  { left }: MoveOfRuntime,
  given: InstallationNamed,
  { folder, node, timeoutsMs }: RuntimeOfBoros,
): Promise<void> {
  const { previous } = versionsKeptBeside(folder);
  const { succeeded, output } = await runProgramWithinTimeLimit({
    program: node,
    args: [commandLineOfVersionIn(previous), "doctor", "--json", ...flagsThatNameInstallation(given)],
    timeoutMs: timeoutsMs.doctor,
    stop: new AbortController().signal,
  });
  if (succeeded) return;
  refuseToPutBack(
    `the doctor of the previous version, commit ${shortCommitShown(left)} in ${previous}, did not say that it can work here:\n${describeWhatDoctorFoundWrong(output)}`,
  );
}

function waitForEndOfBoros(told: Holder, dataDir: string): Promise<void> {
  return killUnlessEndedInTime(told, async () => {
    const holder = await workingIn(dataDir);
    return holder?.pid === told.pid && holder.startedAt === told.startedAt;
  });
}

async function endBorosAtWork(told: Holder, dataDir: string, givenUp: CommitId): Promise<void> {
  try {
    process.kill(told.pid, "SIGTERM");
    await waitForEndOfBoros(told, dataDir);
  } catch (failure) {
    if (failedWith(failure, GONE_CODE)) return;
    throw new Error(
      `the previous version was put back, but the boros at work, process ${told.pid}, was not seen to end: ${saidBy(failure)}; it runs commit ${shortCommitShown(givenUp)} until it ends, so end it by hand`,
    );
  }
}

function renamePreviousVersionIntoPlace(folder: string): void {
  const { previous, discarded } = versionsKeptBeside(folder);
  const failure = renameFoldersOrPutThemBack([
    { from: folder, to: discarded },
    { from: previous, to: folder },
  ]);
  if (failure !== undefined) refuseToPutBack(`${failure}; once that is mended, put-back can be asked again`);
}

export async function putRuntimeBack(
  app: Pick<Application, "store" | "clock">,
  given: InstallationNamed,
  say: (line: string) => void,
  runtime: RuntimeOfBoros = RUNTIME_OF_THIS_BOROS,
): Promise<number> {
  const { folder } = runtime;
  const move = await readLastMoveOfRuntime(app);
  if (move === undefined)
    return refuseToPutBack(`no move of boros to a new commit is recorded in ${given.dataDir}`);
  const { left, taken } = move;
  refuseUnlessMoveStillHolds(move, folder);
  await refuseUnlessPreviousVersionCanWork(move, given, runtime);
  await rm(versionsKeptBeside(folder).discarded, { recursive: true, force: true });
  // why: the boros at work goes on beside that doctor and may take a newer commit meanwhile; held by "is refused when the runtime moved while the doctor of the previous version looked"
  refuseUnlessMoveStillHolds(move, folder);
  const refusal = { running: left, tried: taken, stage: "putBack", printed: "", kept: "end" } as const;
  await recordRefusedUpdate(app, { ...refusal, at: app.clock.now() });
  // why: a boros found only after the renames may be the one that the service started from the restored folder; held by "leaves alone a boros that starts right after the renames, when none worked before them"
  const worker = await workingIn(given.dataDir);
  renamePreviousVersionIntoPlace(folder);
  say(`commit ${shortCommitShown(left)} runs from now on, in ${folder}`);
  say(
    `commit ${shortCommitShown(taken)} was given up: it is not tried again, while a newer commit of the trunk is`,
  );
  say(
    "the service starts boros again by itself: a boros that was started by hand has to be started again by hand",
  );
  if (worker !== undefined) await endBorosAtWork(worker, given.dataDir, taken);
  return EXIT_OK;
}
