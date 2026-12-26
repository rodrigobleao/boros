import { existsSync, renameSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type Application,
  type ProjectConfig,
  type RefusedUpdate,
  recordRefusedUpdate,
  saidBy,
} from "@boros/application";
import { type CommitId, CommitIdSchema, failedWith, MS_PER_MINUTE } from "@boros/kernel";
import { gitOutput, isAncestor, trunkOf } from "@boros/workspace-git";
import { shortCommitShown } from "./history-words.ts";
import { type LimitedCommand, runProgramWithinTimeLimit } from "./limited-command.ts";
import { atAPace, type Paced } from "./readings.ts";

export const FOLLOWED_TRUNK_LOOK_EVERY_MS = MS_PER_MINUTE;

const TAKE_TIMEOUT_MS = 5 * MS_PER_MINUTE;
const INSTALL_TIMEOUT_MS = 15 * MS_PER_MINUTE;
const DOCTOR_TIMEOUT_MS = 5 * MS_PER_MINUTE;

const CODES_OF_A_COPY_WITH_NO_MARK = ["ENOENT", "ENOTDIR", "EISDIR"];

const TROUBLE_SUBJECT_OF_FOLLOWED_TRUNK = "the trunk that this boros follows";

type UpdateStage = RefusedUpdate["stage"];

export type RuntimeOfBoros = {
  readonly folder: string;
  readonly git: string;
  readonly pnpm: string;
  readonly node: string;
  readonly timeoutsMs: Readonly<Record<UpdateStage, number>>;
};

export const RUNTIME_OF_THIS_BOROS: RuntimeOfBoros = {
  folder: join(import.meta.dirname, "../../.."),
  git: "git",
  pnpm: "pnpm",
  node: process.execPath,
  timeoutsMs: { take: TAKE_TIMEOUT_MS, install: INSTALL_TIMEOUT_MS, doctor: DOCTOR_TIMEOUT_MS },
};

export type FollowedTrunk = {
  readonly project: ProjectConfig;
  readonly running: CommitId | undefined;
  readonly doctorFlags: readonly string[];
};

export type TrunkFollowedWhileServing = Omit<FollowedTrunk, "running"> & {
  readonly runtime: RuntimeOfBoros;
  readonly everyMs: number;
};

type TriedUpdate = Pick<RefusedUpdate, "running" | "tried">;

type Move = { readonly from: string; readonly to: string };

export type TakenUpdate = { readonly whyBorosEnds: string };

type StageCommand = Pick<LimitedCommand, "program" | "args" | "folder"> & { readonly stage: UpdateStage };

export class SelfUpdates {
  private readonly app: Pick<Application, "store" | "clock" | "troubles">;
  private followed: FollowedTrunk;
  private readonly runtime: RuntimeOfBoros;
  private readonly copy: string;
  private readonly markOfReadyCopy: string;
  private readonly previous: string;
  private readonly discarded: string;
  private ready: TriedUpdate | undefined;

  constructor(
    app: Pick<Application, "store" | "clock" | "troubles">,
    followed: FollowedTrunk,
    runtime: RuntimeOfBoros = RUNTIME_OF_THIS_BOROS,
  ) {
    this.app = app;
    this.followed = followed;
    this.runtime = runtime;
    this.copy = `${runtime.folder}.next`;
    this.markOfReadyCopy = join(this.copy, ".git", "boros-ready");
    this.previous = `${runtime.folder}.previous`;
    this.discarded = `${runtime.folder}.discarded`;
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
    if (tried === running) return this.removeCopy();
    const refusal = await this.app.store.transaction((tx) => tx.refusalOfUpdateTo(tried));
    if (refusal !== "none") {
      await this.removeCopy();
      if (refusal === "readable") return;
      throw new Error(
        `The commit ${tried} of the trunk ${project.trunk} of the project ${project.id} was refused before, in a record that this boros cannot read: it is not tried again, and the summary does not show it.`,
      );
    }
    if (!(await isAncestor(project.repository, running, tried))) {
      const why = `The trunk ${project.trunk} of the project ${project.id} does not hold the commit that runs, ${running}.`;
      return this.refuseUpdate({ running, tried }, "take", why);
    }
    if ((await this.readCommitOfReadyCopy()) !== tried) return this.prepareCopy({ running, tried }, stop);
    this.ready = { running, tried };
  }

  async takeReadyCopy(): Promise<TakenUpdate | undefined> {
    const marked = await this.readCommitOfReadyCopy();
    const update = this.ready;
    if (update === undefined || marked !== update.tried) return undefined;
    const refusal = this.swapRuntimeForReadyCopy();
    if (refusal === undefined) {
      this.followed = { ...this.followed, running: update.tried };
      return { whyBorosEnds: this.describeEndAfterTaking(update) };
    }
    this.ready = undefined;
    await this.refuseUpdate(update, "take", refusal);
    return undefined;
  }

  private swapRuntimeForReadyCopy(): string | undefined {
    const { copy, previous, discarded, runtime } = this;
    const moves: Move[] = [
      { from: runtime.folder, to: previous },
      { from: copy, to: runtime.folder },
    ];
    if (existsSync(previous)) moves.unshift({ from: previous, to: discarded });
    const made: Move[] = [];
    try {
      for (const move of moves) {
        renameSync(move.from, move.to);
        made.unshift(move);
      }
    } catch (failure) {
      for (const { from, to } of made) renameSync(to, from);
      return saidBy(failure);
    }
    return undefined;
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

  private refuseUpdate(update: TriedUpdate, stage: UpdateStage, printed: string): Promise<void> {
    return recordRefusedUpdate(this.app, { ...update, stage, printed, at: this.app.clock.now() });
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
      const { succeeded, output } = await runProgramWithinTimeLimit({ ...command, timeoutMs, stop });
      if (stop.aborted) return;
      if (!succeeded) {
        await this.refuseUpdate(update, stage, output);
        return this.removeCopy();
      }
    }
    await writeFile(this.markOfReadyCopy, update.tried);
    this.ready = update;
  }

  private removeCopy(): Promise<void> {
    return rm(this.copy, { recursive: true, force: true });
  }

  private commandsThatPrepareCopy(tried: CommitId): readonly StageCommand[] {
    const { copy: folder, runtime, followed } = this;
    const entry = join(folder, "packages/cli/bin/boros.mjs");
    return [
      { stage: "take", program: runtime.git, args: ["clone", followed.project.repository, folder] },
      { stage: "take", program: runtime.git, args: ["checkout", tried], folder },
      { stage: "install", program: runtime.pnpm, args: ["install", "--frozen-lockfile"], folder },
      { stage: "doctor", program: runtime.node, args: [entry, "doctor", ...followed.doctorFlags] },
    ];
  }
}

export type TrunkFollowing = {
  readonly updates: SelfUpdates;
  startLooks(onReadyCopy: () => void): Paced;
};

export function followTrunkWhileServing(
  app: Pick<Application, "store" | "clock" | "troubles">,
  running: CommitId | undefined,
  { project, doctorFlags, runtime, everyMs }: TrunkFollowedWhileServing,
): TrunkFollowing {
  const updates = new SelfUpdates(app, { project, running, doctorFlags }, runtime);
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
