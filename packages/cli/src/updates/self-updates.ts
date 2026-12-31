import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type Application,
  type PrintedByUpdate,
  type ProjectConfig,
  type RefusedUpdate,
  recordMoveOfRuntime,
  recordRefusedUpdate,
} from "@boros/application";
import { type CommitId, CommitIdSchema, failedWith, MS_PER_MINUTE, MS_PER_SECOND } from "@boros/kernel";
import { SCHEMA_VERSION } from "@boros/store-sqlite";
import { gitOutput, isAncestor, trunkOf } from "@boros/workspace-git";
import { shortCommitShown } from "../history/history-words.ts";
import { EXIT_TIMEOUT_MS } from "../installation/stop.ts";
import {
  type EndOfLimitedCommand,
  type LimitedCommand,
  runProgramWithinTimeLimit,
} from "../shared/limited-command.ts";
import { atAPace, type Paced } from "../shared/readings.ts";
import { type StageOfCommitGivenUp, TellingOfRefusedCommits } from "./refused-update.ts";
import { commandLineOfVersionIn, renameFoldersOrPutThemBack, versionsKeptBeside } from "./runtime-folders.ts";
import { forgetReplacedVersionOrDescribeFailure } from "./unproven-version.ts";
import { findRefusalOfRehearsal } from "./update-rehearsal.ts";
import { closeTrialOfUpdate, openTrialOfUpdate } from "./update-trial.ts";

export const FOLLOWED_TRUNK_LOOK_EVERY_MS = MS_PER_MINUTE;

const TAKE_TIMEOUT_MS = 5 * MS_PER_MINUTE;
const INSTALL_TIMEOUT_MS = 15 * MS_PER_MINUTE;
const DOCTOR_TIMEOUT_MS = 5 * MS_PER_MINUTE;
const REHEARSAL_TIMEOUT_MS = 60 * MS_PER_MINUTE;

// why: boros stop kills a boros that has not ended in time, and nobody would then end a rehearsal that does not clear up; held by "is ended before boros stop kills boros, also when it does not clear up"
const REHEARSAL_TIME_TO_CLEAR_MS = EXIT_TIMEOUT_MS - MS_PER_SECOND;

const CODES_OF_A_COPY_WITH_NO_MARK = ["ENOENT", "ENOTDIR", "EISDIR"];

const TROUBLE_SUBJECT_OF_FOLLOWED_TRUNK = "the trunk that this boros follows";

type UpdateStage = Exclude<RefusedUpdate["stage"], StageOfCommitGivenUp>;

export type RuntimeOfBoros = {
  readonly folder: string;
  readonly git: string;
  readonly pnpm: string;
  readonly node: string;
  readonly timeoutsMs: Readonly<Record<UpdateStage, number>>;
};

export const RUNTIME_OF_THIS_BOROS: RuntimeOfBoros = {
  folder: join(import.meta.dirname, "../../../.."),
  git: "git",
  pnpm: "pnpm",
  node: process.execPath,
  timeoutsMs: {
    take: TAKE_TIMEOUT_MS,
    install: INSTALL_TIMEOUT_MS,
    doctor: DOCTOR_TIMEOUT_MS,
    rehearsal: REHEARSAL_TIMEOUT_MS,
  },
};

type AppThatUpdatesItself = Pick<Application, "store" | "clock" | "troubles" | "policy">;

type RuntimeServed = { readonly running: CommitId | undefined; readonly dataDir: string };

export type FollowedTrunk = RuntimeServed & {
  readonly project: ProjectConfig;
  readonly doctorFlags: readonly string[];
  readonly rehearsalFlags: readonly string[];
};

export type TrunkFollowedWhileServing = Omit<FollowedTrunk, keyof RuntimeServed> & {
  readonly runtime: RuntimeOfBoros;
  readonly everyMs: number;
};

type TriedUpdate = Pick<RefusedUpdate, "running" | "tried">;

export type TakenUpdate = { readonly whyBorosEnds: string };

type StageCommand = Omit<LimitedCommand, "timeoutMs" | "stop"> & { readonly stage: UpdateStage };

export class SelfUpdates {
  private readonly app: AppThatUpdatesItself;
  private followed: FollowedTrunk;
  private readonly runtime: RuntimeOfBoros;
  private readonly copy: string;
  private readonly markOfReadyCopy: string;
  private readonly previous: string;
  private readonly discarded: string;
  private readonly refusedCommits: TellingOfRefusedCommits;
  private ready: TriedUpdate | undefined;

  constructor(
    app: AppThatUpdatesItself,
    followed: FollowedTrunk,
    runtime: RuntimeOfBoros = RUNTIME_OF_THIS_BOROS,
  ) {
    this.app = app;
    this.followed = followed;
    this.runtime = runtime;
    this.copy = `${runtime.folder}.next`;
    this.markOfReadyCopy = join(this.copy, ".git", "boros-ready");
    const { previous, discarded } = versionsKeptBeside(runtime.folder);
    this.previous = previous;
    this.discarded = discarded;
    this.refusedCommits = new TellingOfRefusedCommits(app.troubles);
  }

  every(everyMs: number, onReadyCopy: () => void): Paced {
    const stopping = new AbortController();
    const lookCountingReadyCopies = async (): Promise<number> => {
      await this.lookAtFollowedTrunk(stopping.signal);
      return this.ready === undefined ? 0 : 1;
    };
    const looks = atAPace(this.app.troubles, TROUBLE_SUBJECT_OF_FOLLOWED_TRUNK, lookCountingReadyCopies, {
      everyMs,
      onOpened: onReadyCopy,
    });
    return {
      stop: () => {
        stopping.abort();
        return looks.stop();
      },
    };
  }

  async lookAtFollowedTrunk(stop: AbortSignal): Promise<void> {
    this.ready = undefined;
    const { project, running } = this.followed;
    if (running === undefined) {
      throw new Error(
        `The trunk of the project ${project.id} is not followed: it is not known which commit the runtime ${this.runtime.folder} is at.`,
      );
    }
    await this.removeDiscardedVersion();
    const tried = CommitIdSchema.parse(await gitOutput(project.repository, ["rev-parse", trunkOf(project)]));
    if (tried === running) {
      this.refusedCommits.tellNoCommitRefused();
      return this.removeCopy();
    }
    const refusal = await this.app.store.transaction((tx) => tx.refusalOfUpdateTo(tried));
    if (refusal.kind !== "none") {
      if (refusal.kind === "readable")
        this.refusedCommits.tellRefusalRecordedBefore({ ...refusal.update, running });
      await this.removeCopy();
      if (refusal.kind === "readable") return;
      throw new Error(
        `The commit ${tried} of the trunk ${project.trunk} of the project ${project.id} was refused before, in a record that this boros cannot read: it is not tried again, and the summary does not show it.`,
      );
    }
    if (!(await isAncestor(project.repository, running, tried))) {
      const why = `The trunk ${project.trunk} of the project ${project.id} does not hold the commit that runs, ${running}.`;
      return this.refuseUpdate({ running, tried }, "take", { printed: why, kept: "end" });
    }
    if ((await this.readCommitOfReadyCopy()) !== tried) return this.prepareCopy({ running, tried }, stop);
    this.keepCopyAsReady({ running, tried });
  }

  async takeReadyCopy(): Promise<TakenUpdate | undefined> {
    const marked = await this.readCommitOfReadyCopy();
    const update = this.ready;
    if (update === undefined || marked !== update.tried) return undefined;
    const { running: left, tried: taken } = update;
    await recordMoveOfRuntime(this.app, { left, taken, at: this.app.clock.now() });
    // why: a look goes on beside the taking and may leave another copy there while the record is written; held by "is left when a look finds the trunk elsewhere while the move is recorded: %s"
    if (this.ready?.tried !== taken) return undefined;
    const { dataDir } = this.followed;
    const limits = this.app.policy.updateTrial;
    const tablesOfLeft = SCHEMA_VERSION;
    openTrialOfUpdate(dataDir, { folder: this.runtime.folder, left, taken, limits, tablesOfLeft });
    const refusal = this.swapRuntimeForReadyCopy();
    if (refusal === undefined) {
      this.followed = { ...this.followed, running: update.tried };
      const whyNotForgotten = forgetReplacedVersionOrDescribeFailure(dataDir);
      return { whyBorosEnds: `${this.describeEndAfterTaking(update)}${whyNotForgotten}` };
    }
    this.ready = undefined;
    closeTrialOfUpdate(dataDir);
    await this.refuseUpdate(update, "take", { printed: refusal, kept: "end" });
    return undefined;
  }

  private swapRuntimeForReadyCopy(): string | undefined {
    const { copy, previous, discarded, runtime } = this;
    const setAside = existsSync(previous) ? [{ from: previous, to: discarded }] : [];
    return renameFoldersOrPutThemBack([
      ...setAside,
      { from: runtime.folder, to: previous },
      { from: copy, to: runtime.folder },
    ]);
  }

  private describeEndAfterTaking({ running, tried }: TriedUpdate): string {
    const { id, trunk } = this.followed.project;
    return (
      `boros: took commit ${shortCommitShown(tried)} of the trunk ${trunk} of the project ${id} into ${this.runtime.folder}, ` +
      `and kept ${shortCommitShown(running)}, which ran there, in ${this.previous}; ` +
      "ending so that the service starts boros again: a boros that was started by hand has to be started again by hand"
    );
  }

  private removeDiscardedVersion(): Promise<void> {
    return rm(this.discarded, { recursive: true, force: true });
  }

  private async refuseUpdate(
    update: TriedUpdate,
    stage: UpdateStage,
    printed: PrintedByUpdate,
  ): Promise<void> {
    const at = this.app.clock.now();
    const refused = await recordRefusedUpdate(this.app, { ...update, stage, ...printed, at });
    this.refusedCommits.tellRefusalJustRecorded(refused, printed);
  }

  private findRefusalAtStage(stage: UpdateStage, ended: EndOfLimitedCommand): PrintedByUpdate | undefined {
    if (stage === "rehearsal") return findRefusalOfRehearsal(ended, this.followed.project);
    return ended.succeeded ? undefined : { printed: ended.output, kept: "end" };
  }

  private async readCommitOfReadyCopy(): Promise<string | undefined> {
    try {
      return await readFile(this.markOfReadyCopy, "utf8");
    } catch (failure) {
      if (CODES_OF_A_COPY_WITH_NO_MARK.some((code) => failedWith(failure, code))) return undefined;
      throw failure;
    }
  }

  private async prepareCopy(update: TriedUpdate, stop: AbortSignal): Promise<void> {
    await this.removeCopy();
    for (const { stage, ...command } of this.commandsThatPrepareCopy(update.tried)) {
      const timeoutMs = this.runtime.timeoutsMs[stage];
      const ended = await runProgramWithinTimeLimit({ ...command, timeoutMs, stop });
      if (stop.aborted) return;
      const refusal = this.findRefusalAtStage(stage, ended);
      if (refusal !== undefined) {
        await this.refuseUpdate(update, stage, refusal);
        return this.removeCopy();
      }
    }
    await writeFile(this.markOfReadyCopy, update.tried);
    this.keepCopyAsReady(update);
  }

  private keepCopyAsReady(update: TriedUpdate): void {
    this.refusedCommits.tellNoCommitRefused();
    this.ready = update;
  }

  private removeCopy(): Promise<void> {
    return rm(this.copy, { recursive: true, force: true });
  }

  private commandsThatPrepareCopy(tried: CommitId): readonly StageCommand[] {
    const { copy: folder, runtime, followed } = this;
    const entry = commandLineOfVersionIn(folder);
    return [
      { stage: "take", program: runtime.git, args: ["clone", followed.project.repository, folder] },
      { stage: "take", program: runtime.git, args: ["checkout", tried], folder },
      { stage: "install", program: runtime.pnpm, args: ["install", "--frozen-lockfile"], folder },
      { stage: "doctor", program: runtime.node, args: [entry, "doctor", ...followed.doctorFlags] },
      {
        stage: "rehearsal",
        program: runtime.node,
        args: [entry, "doctor", "--rehearse", "--json", ...followed.rehearsalFlags],
        timeToClearMs: REHEARSAL_TIME_TO_CLEAR_MS,
      },
    ];
  }
}

export type TrunkFollowing = {
  readonly updates: SelfUpdates;
  startLooks(onReadyCopy: () => void): Paced;
};

export function followTrunkWhileServing(
  app: AppThatUpdatesItself,
  served: RuntimeServed,
  { runtime, everyMs, ...followed }: TrunkFollowedWhileServing,
): TrunkFollowing {
  const updates = new SelfUpdates(app, { ...followed, ...served }, runtime);
  return { updates, startLooks: (onReadyCopy) => updates.every(everyMs, onReadyCopy) };
}

export async function takeReadyCopyOrElse<Due>(
  following: TrunkFollowing | undefined,
  restartToRunTakenCopy: (taken: TakenUpdate) => Promise<undefined>,
  spendIdleMomentOtherwise: () => Promise<Due>,
): Promise<Due | undefined> {
  const taken = await following?.updates.takeReadyCopy();
  return taken === undefined ? spendIdleMomentOtherwise() : restartToRunTakenCopy(taken);
}
