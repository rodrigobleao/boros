import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type Application, composeRefusedUpdate, type RefusedUpdate, saidBy } from "@boros/application";
import {
  type CopyOfUpdateSought,
  DatabaseCheckup,
  describeWhatWouldBeLost,
  type EndOfPuttingCopyInPlace,
  findCopyOfUpdate,
  findWhoReadsDatabase,
  pathOfGivenUpStore,
  putCopyInPlace,
} from "@boros/store-sqlite";
import { DATABASE_FILE } from "../constants.ts";
import { shortCommitShown } from "../history/history-words.ts";
import type { InstallationNamed } from "../installation/installation-flags.ts";
import { acquireInstanceLock, workingIn } from "../installation/instance-lock.ts";
import { commitOf } from "./commit.ts";
import {
  type EndOfGoingBack,
  endBorosUnlessGone,
  findWhyMoveNoLongerHolds,
  findWhyPreviousVersionCannotWork,
} from "./put-back.ts";
import {
  renamePreviousVersionIntoPlace,
  renameVersionGivenUpIntoPlace,
  versionsKeptBeside,
} from "./runtime-folders.ts";
import type { RuntimeOfBoros } from "./self-updates.ts";
import { describeStoreGivenUp, describeStoreGivenUpForRecord } from "./store-given-up.ts";
import type { FindingOfDoctor } from "./update-rehearsal.ts";
import { changeOpenTrialOf, type TrialOfUpdate } from "./update-trial.ts";

type NothingMoved = Extract<EndOfGoingBack, { kind: "nothingMoved" }>;
type CopyFound = Extract<CopyOfUpdateSought, { kind: "found" }>;

export type WayBackWithStore = Pick<Application, "clock"> & {
  readonly given: InstallationNamed;
  readonly runtime: RuntimeOfBoros;
  readonly trial: Pick<TrialOfUpdate, "left" | "taken">;
  readonly why: string;
  readonly endVersionServed: () => Promise<unknown>;
};

type Exchange = WayBackWithStore & {
  readonly database: string;
  readonly isPreviousVersionInPlace: boolean;
};

function findCopyOnceVersionsAreThere(exchange: Exchange): CopyFound | NothingMoved {
  const { runtime, trial, database, isPreviousVersionInPlace } = exchange;
  const why = isPreviousVersionInPlace ? undefined : findWhyMoveNoLongerHolds(trial, runtime.folder);
  if (why !== undefined) return { kind: "nothingMoved", why };
  const sought = findCopyOfUpdate(database, trial);
  return sought.kind === "found" ? sought : { kind: "nothingMoved", why: sought.why };
}

async function findWhyDoctorRefuses(exchange: Exchange): Promise<string | undefined> {
  const { given, runtime, trial, database, isPreviousVersionInPlace } = exchange;
  const { folder } = runtime;
  const previous = isPreviousVersionInPlace ? folder : versionsKeptBeside(folder).previous;
  const findings = await new DatabaseCheckup(database).examine();
  const seenOfDatabase = findings.map(({ seen }) => seen);
  const isOfDatabaseVersion = ({ seen }: FindingOfDoctor) => seenOfDatabase.includes(seen);
  return findWhyPreviousVersionCannotWork(
    { commit: trial.left, previous },
    given,
    runtime,
    isOfDatabaseVersion,
  );
}

function putStoreBack(database: string, refusal: RefusedUpdate): EndOfPuttingCopyInPlace {
  try {
    return putCopyInPlace(database, refusal);
  } catch (failure) {
    // why: the disk may fail once the copy has its place, and the store is back by then; held by "is over once the store is in place, also when the disk fails right after"
    if (findWhoReadsDatabase(database).kind === "thisBoros") return { kind: "inPlace" };
    throw failure;
  }
}

function exchangeVersionsAndStores(exchange: Exchange): EndOfGoingBack {
  const { clock, given, runtime, trial, why, database, isPreviousVersionInPlace } = exchange;
  const { left, taken } = trial;
  // why: the version on trial went on beside the doctor and may have taken a newer commit meanwhile; held by "moves nothing when the version took a newer commit while the doctor looked"
  const sought = findCopyOnceVersionsAreThere(exchange);
  if (sought.kind === "nothingMoved") return sought;
  const lost = describeWhatWouldBeLost(database, sought.copy);
  const storeGivenUp = { path: pathOfGivenUpStore(database), lost };
  const ofStore = describeStoreGivenUp(storeGivenUp);
  const noted = changeOpenTrialOf(taken, given.dataDir, (open) => ({ ...open, givenUp: { why, ofStore } }));
  if (noted === undefined) return { kind: "nothingMoved", why: "its trial was closed meanwhile" };
  const refusal = composeRefusedUpdate({
    running: left,
    tried: taken,
    stage: "trial",
    printed: `${describeStoreGivenUpForRecord(storeGivenUp)}\n${why}`,
    kept: "start",
    at: clock.now(),
  });
  const whyNotRenamed = isPreviousVersionInPlace ? undefined : renamePreviousVersionIntoPlace(runtime.folder);
  if (whyNotRenamed !== undefined) return { kind: "nothingMoved", why: whyNotRenamed };
  const end = putStoreBack(database, refusal);
  return end.kind === "inPlace" ? { kind: "wentBack", ofStore } : end;
}

async function goBackOnceEveryBorosEnded(exchange: Exchange): Promise<EndOfGoingBack> {
  const { given, runtime, endVersionServed, isPreviousVersionInPlace } = exchange;
  const { dataDir } = given;
  const sought = findCopyOnceVersionsAreThere(exchange);
  if (sought.kind === "nothingMoved") return sought;
  const whyRefused = await findWhyDoctorRefuses(exchange);
  if (whyRefused !== undefined) return { kind: "nothingMoved", why: whyRefused };
  if (!isPreviousVersionInPlace) {
    await rm(versionsKeptBeside(runtime.folder).discarded, { recursive: true, force: true });
  }
  await endVersionServed();
  const worker = await workingIn(dataDir);
  if (worker !== undefined) await endBorosUnlessGone(worker, dataDir);
  const lock = await acquireInstanceLock(dataDir);
  try {
    return exchangeVersionsAndStores(exchange);
  } finally {
    lock.release();
  }
}

function putVersionGivenUpInFolder({ runtime, trial }: WayBackWithStore): string {
  const { folder } = runtime;
  const { left, taken } = trial;
  if (commitOf(folder) !== left) return "";
  const { discarded } = versionsKeptBeside(folder);
  const failure =
    commitOf(discarded) === taken
      ? renameVersionGivenUpIntoPlace(folder)
      : `it is not in ${discarded} any more`;
  if (failure === undefined) return "";
  return `; commit ${shortCommitShown(taken)} could not be put in ${folder} again, which holds commit ${shortCommitShown(left)}, and that one cannot read the database: ${failure}`;
}

export async function goBackWithStore(wayBack: WayBackWithStore): Promise<EndOfGoingBack> {
  const { given, runtime, trial } = wayBack;
  const database = join(given.dataDir, DATABASE_FILE);
  const isPreviousVersionInPlace = commitOf(runtime.folder) === trial.left;
  let end: EndOfGoingBack;
  try {
    end = await goBackOnceEveryBorosEnded({ ...wayBack, database, isPreviousVersionInPlace });
  } catch (failure) {
    end = { kind: "nothingMoved", why: saidBy(failure) };
  }
  if (end.kind !== "nothingMoved") return end;
  return { ...end, why: `${end.why}${putVersionGivenUpInFolder(wayBack)}` };
}
