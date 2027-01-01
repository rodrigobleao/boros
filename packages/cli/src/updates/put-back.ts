import { rm } from "node:fs/promises";
import {
  type Application,
  type MoveOfRuntime,
  type PrintedByUpdate,
  recordRefusedUpdate,
  saidBy,
} from "@boros/application";
import { type CommitId, failedWith } from "@boros/kernel";
import { EXIT_OK } from "../constants.ts";
import { visibleLinesPrinted } from "../history/history.ts";
import { shortCommitShown } from "../history/history-words.ts";
import { flagsThatNameInstallation, type InstallationNamed } from "../installation/installation-flags.ts";
import { type Holder, workingIn } from "../installation/instance-lock.ts";
import { killUnlessEndedInTime } from "../installation/stop.ts";
import { runProgramWithinTimeLimit } from "../shared/limited-command.ts";
import { commitOf } from "./commit.ts";
import type { StageOfCommitGivenUp } from "./refused-update.ts";
import {
  commandLineOfVersionIn,
  renamePreviousVersionIntoPlace,
  versionsKeptBeside,
} from "./runtime-folders.ts";
import { RUNTIME_OF_THIS_BOROS, type RuntimeOfBoros } from "./self-updates.ts";
import { type FindingOfDoctor, findLastAnswerOfDoctor } from "./update-rehearsal.ts";

const GONE_CODE = "ESRCH";

export type GoingBack = {
  readonly given: InstallationNamed;
  readonly runtime: RuntimeOfBoros;
  readonly refusal: PrintedByUpdate & { readonly stage: StageOfCommitGivenUp };
};

export type EndOfGoingBack =
  | { readonly kind: "wentBack"; readonly ofStore?: string | undefined }
  | { readonly kind: "nothingMoved"; readonly why: string }
  | { readonly kind: "wentBackWithBorosUnended"; readonly why: string };

async function readLastMoveOfRuntime({
  store,
}: Pick<Application, "store">): Promise<MoveOfRuntime | undefined> {
  const records = await store.transaction((tx) => tx.installationRecords());
  return records.findLast((record) => record.kind === "runtimeMoved");
}

function describeFolderAtAnotherCommit(
  folder: string,
  commit: CommitId,
  whatMoveDid: "put" | "kept",
): string | undefined {
  const found = commitOf(folder);
  if (found === commit) return undefined;
  const there = found === undefined ? "no commit that git can read" : `commit ${shortCommitShown(found)}`;
  return `the last recorded move ${whatMoveDid} commit ${shortCommitShown(commit)} in ${folder}, where there is ${there} now`;
}

export function findWhyMoveNoLongerHolds(
  { left, taken }: Pick<MoveOfRuntime, "left" | "taken">,
  folder: string,
): string | undefined {
  if (commitOf(folder) === left)
    return `${folder} is at commit ${shortCommitShown(left)} already, the one that the last recorded move left`;
  return (
    describeFolderAtAnotherCommit(folder, taken, "put") ??
    describeFolderAtAnotherCommit(versionsKeptBeside(folder).previous, left, "kept")
  );
}

export function describeWhatDoctorFoundWrong(output: string): string {
  const findings = findLastAnswerOfDoctor(output)?.findings ?? [];
  const wrong = findings
    .filter(({ status }) => status === "wrong")
    .map(({ name, project, seen, said = "" }) => {
      const label = project === undefined ? name : `${name} (${project})`;
      return `${label}: ${seen}\n${said}`;
    });
  return visibleLinesPrinted(wrong.length === 0 ? output : wrong.join("\n")).join("\n");
}

function isEachFaultAnsweredElsewhere(
  output: string,
  isAnsweredElsewhere: (finding: FindingOfDoctor) => boolean,
): boolean {
  const findings = findLastAnswerOfDoctor(output)?.findings ?? [];
  const wrong = findings.filter(({ status }) => status === "wrong");
  return wrong.length > 0 && wrong.every(isAnsweredElsewhere);
}

export async function findWhyPreviousVersionCannotWork(
  { commit, previous }: { readonly commit: CommitId; readonly previous: string },
  given: InstallationNamed,
  { node, timeoutsMs }: RuntimeOfBoros,
  isAnsweredElsewhere: (finding: FindingOfDoctor) => boolean = () => false,
): Promise<string | undefined> {
  const { succeeded, output } = await runProgramWithinTimeLimit({
    program: node,
    args: [commandLineOfVersionIn(previous), "doctor", "--json", ...flagsThatNameInstallation(given)],
    timeoutMs: timeoutsMs.doctor,
    stop: new AbortController().signal,
  });
  if (succeeded || isEachFaultAnsweredElsewhere(output, isAnsweredElsewhere)) return undefined;
  return `the doctor of the previous version, commit ${shortCommitShown(commit)} in ${previous}, did not say that it can work here:\n${describeWhatDoctorFoundWrong(output)}`;
}

function waitForEndOfBoros(told: Holder, dataDir: string): Promise<void> {
  return killUnlessEndedInTime(told, async () => {
    const holder = await workingIn(dataDir);
    return holder?.pid === told.pid && holder.startedAt === told.startedAt;
  });
}

export async function endBorosUnlessGone(told: Holder, dataDir: string): Promise<void> {
  try {
    process.kill(told.pid, "SIGTERM");
    await waitForEndOfBoros(told, dataDir);
  } catch (failure) {
    if (!failedWith(failure, GONE_CODE)) throw failure;
  }
}

async function endBorosAtWork(told: Holder, dataDir: string, givenUp: CommitId): Promise<EndOfGoingBack> {
  try {
    await endBorosUnlessGone(told, dataDir);
  } catch (failure) {
    const why = `the previous version was put back, but the boros at work, process ${told.pid}, was not seen to end: ${saidBy(failure)}; it runs commit ${shortCommitShown(givenUp)} until it ends, so end it by hand`;
    return { kind: "wentBackWithBorosUnended", why };
  }
  return { kind: "wentBack" };
}

function sayWhichCommitRunsNow(
  { left, taken }: MoveOfRuntime,
  folder: string,
  say: (line: string) => void,
): void {
  say(`commit ${shortCommitShown(left)} runs from now on, in ${folder}`);
  say(
    `commit ${shortCommitShown(taken)} was given up: it is not tried again, while a newer commit of the trunk is`,
  );
  say(
    "the service starts boros again by itself: a boros that was started by hand has to be started again by hand",
  );
}

export async function goBackToPreviousVersion(
  app: Pick<Application, "store" | "clock">,
  { given, runtime, refusal }: GoingBack,
  say: (line: string) => void,
): Promise<EndOfGoingBack> {
  const { folder } = runtime;
  const move = await readLastMoveOfRuntime(app);
  if (move === undefined) {
    const why = `no move of boros to a new commit is recorded in ${given.dataDir}`;
    return { kind: "nothingMoved", why };
  }
  const { left, taken } = move;
  const { previous, discarded } = versionsKeptBeside(folder);
  const whyNotPossible =
    findWhyMoveNoLongerHolds(move, folder) ??
    (await findWhyPreviousVersionCannotWork({ commit: left, previous }, given, runtime));
  if (whyNotPossible !== undefined) return { kind: "nothingMoved", why: whyNotPossible };
  await rm(discarded, { recursive: true, force: true });
  // why: the boros at work goes on beside that doctor and may take a newer commit meanwhile; held by "is refused when the runtime moved while the doctor of the previous version looked"
  const whyNoLonger = findWhyMoveNoLongerHolds(move, folder);
  if (whyNoLonger !== undefined) return { kind: "nothingMoved", why: whyNoLonger };
  await recordRefusedUpdate(app, { running: left, tried: taken, ...refusal, at: app.clock.now() });
  // why: a boros found only after the renames may be the one that the service started from the restored folder; held by "leaves alone a boros that starts right after the renames, when none worked before them"
  const worker = await workingIn(given.dataDir);
  const whyNotRenamed = renamePreviousVersionIntoPlace(folder);
  if (whyNotRenamed !== undefined) {
    const why = `${whyNotRenamed}; once that is mended, put-back can be asked again`;
    return { kind: "nothingMoved", why };
  }
  sayWhichCommitRunsNow(move, folder, say);
  return worker === undefined ? { kind: "wentBack" } : endBorosAtWork(worker, given.dataDir, taken);
}

export async function putRuntimeBack(
  app: Pick<Application, "store" | "clock">,
  given: InstallationNamed,
  say: (line: string) => void,
  runtime: RuntimeOfBoros = RUNTIME_OF_THIS_BOROS,
): Promise<number> {
  const refusal = { stage: "putBack", printed: "", kept: "end" } as const;
  const end = await goBackToPreviousVersion(app, { given, runtime, refusal }, say);
  switch (end.kind) {
    case "wentBack":
      return EXIT_OK;
    case "nothingMoved":
      throw new Error(`nothing was put back: ${end.why}`);
    case "wentBackWithBorosUnended":
      throw new Error(end.why);
  }
}
