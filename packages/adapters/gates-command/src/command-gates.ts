import { existsSync, mkdirSync, readdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  type EffectRef,
  type EndingOfRound,
  type GateEvidence,
  type GateOfRound,
  type GateRequest,
  type GateRunner,
  type IsWaitGivenUp,
  type LeftByWork,
  PATCH_VARIABLE,
  RoundCutShort,
  refuseUnheldGateInContainer,
  type Troubles,
} from "@boros/application";
import {
  type ExecResult,
  type ExecSpec,
  type ExecWrapper,
  emptyFolderButForEndings,
  endProcessesLeftByEndedJobs,
  foldersIn,
  foldersOfJobsUnderWay,
  isUnderWay,
  type LeftByEndedJob,
  OUTPUT_FILE,
  processesEndedAfterJobs,
  runCommand,
  stopJob,
  stopMarkOf,
} from "@boros/jobs";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { endEveryGateOfRound, refuseToStartOnceGivenUp } from "./end-gates-of-round.ts";
import {
  explainTemporaryFoldersNotRemoved,
  removeTemporaryFolderOfGate,
  removeTemporaryFoldersLeftInRound,
  runInFoldersOfUnheldGate,
  subjectOfTemporaryFoldersOfRound,
  TemporaryFolderRefused,
} from "./folders-of-unheld-gate.ts";
import { outcomeOfGateNotPassed } from "./gate-ending.ts";
import { gatherEvidence } from "./gate-evidence.ts";
import {
  ASKED_FILE,
  didGatePass,
  findFailedGate,
  letOwnerRemoveFolder,
  nameFolderOfGate,
  nameFolderOfProbe,
  readTextIfThere,
  writeWhatGateIsAsked,
} from "./gate-folder.ts";
import { endOfOutput } from "./gate-output.ts";
import { didProbePrintItsWord, PROBE } from "./gate-probe.ts";
import { variablesOfBorosNamed } from "./gate-variables.ts";

/** What a gate may see of the environment of boros. Nothing else is passed on, secrets least of all. */
const PASSED_ON = ["PATH", "HOME", "TMPDIR", "LANG"];
const PASSED_ON_TO_UNHELD_GATE = ["PATH"];

// why: the sandbox closes the home, and git ends with an error at a config there that it may not read; held by "does not find a setting that only the config of the home holds"
const NO_GLOBAL_GIT_CONFIG = { GIT_CONFIG_GLOBAL: "/dev/null" };

const GATE_DEPTH = 3;
const GATE_DEPTH_IN_ITS_ROUND = 1;

/**
 * Where a command of the round finds the change of the stream, when the round has one. It is said
 * last, so that no variable of the project can point the command somewhere else.
 */
function changeOf(request: GateRequest): Record<string, string> {
  // unobservable: types: a variable that holds nothing is not handed to a program, so both ways are the same to it
  return request.patch === undefined ? {} : { [PATCH_VARIABLE]: request.patch };
}

const ASKED_BY_NO_ONE = "";

/**
 * Ends the job of a gate that the round no longer asks for, with everything it started. The folder
 * forgets what was asked of it first: its job is stopped for good, so it must never be taken for
 * a gate again, also when this is cut short. Only the mark of this folder is left, never the one
 * of the round, which would stop the gates that are asked for too.
 */
async function endForGood(dir: string): Promise<void> {
  writeFileSync(join(dir, ASKED_FILE), ASKED_BY_NO_ONE);
  await stopJob(dir);
}

/**
 * Gates that are commands of the project. They run in order in the workspace, and the first one
 * that fails ends the round. Each command runs as a job in a folder of its own, which keeps what it
 * printed as evidence. Asked again under the same name, a round goes on from where it was: a gate
 * that ended is not run again, and one still running is waited for. That holds for a gate that is asked the same as before. When the
 * gates of the project changed in between, the job of a gate that the round no longer has is ended,
 * and a gate that is now asked something else starts anew.
 */
/** How the gates of a project that asks for a container are run in one. */
export type ContainerRunner = {
  /** Fails, saying why, when the container of the round cannot be run on this machine. */
  check(request: GateRequest): Promise<void>;
  /** How each command of the round is held in a container of its own. */
  wrap(request: GateRequest): ExecWrapper;
};

export type GateOptions = {
  /** How each command is held in: a sandbox, for example. Run as it is when not given. */
  readonly wrap?: (request: GateRequest) => ExecWrapper;
  /** The way to run a round in a container, for the projects that ask for one. */
  readonly inContainer?: ContainerRunner;
  /** The longest that a round goes without looking at a command it waits for. */
  readonly slowestPollMs?: number;
  readonly troubles?: Troubles | undefined;
};

type JobForGate = {
  readonly request: GateRequest;
  readonly gate: GateOfRound;
  readonly dir: string;
  readonly command: Pick<ExecSpec, "program" | "args" | "timeoutMs">;
  readonly hold: ExecWrapper | undefined;
};

export class CommandGates implements GateRunner {
  private readonly evidenceDir: string;
  private readonly options: GateOptions;

  /** `evidenceDir` is where the output of each gate is kept: a folder per stream, and in it one per round. */
  constructor(evidenceDir: string, options: GateOptions = {}) {
    this.evidenceDir = resolve(evidenceDir);
    this.options = options;
  }

  /** Where a round of gates keeps its evidence. */
  folderOf(ref: GateRequest["ref"]): string {
    return join(this.evidenceDir, ref.stream, ref.id);
  }

  /**
   * How the commands of a round are held in. A round that asks for a container gets one or does not
   * run: it is never run with less than it asked for.
   */
  private async holdFor(request: GateRequest): Promise<ExecWrapper | undefined> {
    if (!request.inContainer) return this.options.wrap?.(request);
    const runner = this.options.inContainer;
    if (!runner)
      throw new Error("The project wants its gates in a container, and boros was given no way to run one.");
    await runner.check(request);
    return runner.wrap(request);
  }

  /**
   * A boros started again after the gates of the project changed asks for the same round with other
   * gates. What the earlier boros left is taken for a gate of this request only when its folder
   * says that the same was asked of it. A job still under way in a folder that this request does
   * not go through is waited for by no one, and is ended: one that ended there stays as evidence.
   * A folder that this request goes through and that was asked something else, or does not say
   * what, is emptied after its job ended, since its answer would be the answer to another question.
   */
  private async forgetWhatIsNotAsked(folder: string, asked: ReadonlyMap<string, string>): Promise<void> {
    for (const name of foldersIn(folder)) {
      const dir = join(folder, name);
      const now = asked.get(name);
      if (now === undefined) {
        if (await isUnderWay(dir)) await endForGood(dir);
      } else if (readTextIfThere(join(dir, ASKED_FILE)) !== now) {
        await endForGood(dir);
        letOwnerRemoveFolder(dir);
        emptyFolderButForEndings(dir);
      }
    }
  }

  private async runForGate(job: JobForGate): Promise<ExecResult | undefined> {
    const { request, gate, dir, command, hold } = job;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ASKED_FILE), writeWhatGateIsAsked(gate, request));
    if (gate.unheld) return this.runWithNothingHolding(job);
    const spec = {
      ...command,
      cwd: request.workspace.path,
      env: {
        ...variablesOfBorosNamed(PASSED_ON),
        ...NO_GLOBAL_GIT_CONFIG,
        ...request.environment,
        ...changeOf(request),
      },
    };
    const held = hold?.(spec, dir) ?? spec;
    const sharedStop = stopMarkOf(dirname(dir));
    return runCommand(dir, held, this.options.slowestPollMs, sharedStop);
  }

  private runWithNothingHolding({ request, dir, command }: JobForGate): Promise<ExecResult | undefined> {
    const env = { ...variablesOfBorosNamed(PASSED_ON_TO_UNHELD_GATE), ...request.environment };
    const spec = { ...command, cwd: request.workspace.path, env };
    return runInFoldersOfUnheldGate(dir, spec, this.options.slowestPollMs, stopMarkOf(dirname(dir)));
  }

  private async runGateOfRound(job: JobForGate): Promise<ExecResult> {
    const { gate, dir } = job;
    let result: ExecResult | undefined;
    try {
      result = await this.runForGate(job);
    } catch (failure) {
      if (failure instanceof TemporaryFolderRefused || !existsSync(stopMarkOf(dirname(dir)))) throw failure;
      throw new RoundCutShort(
        `The round was stopped before the gate ${gate.name} started. Its folder is ${dir}.`,
      );
    }
    if (!result)
      throw new RoundCutShort(`The gate ${gate.name} ended without saying how. Its folder is ${dir}.`);
    return result;
  }

  async runRound(request: GateRequest, isGivenUp?: IsWaitGivenUp): Promise<EndingOfRound> {
    refuseUnheldGateInContainer(request);
    const folder = this.folderOf(request.ref);
    const hold = await this.holdFor(request);
    const named = request.gates.map((gate, index) => ({ gate, name: nameFolderOfGate(index + 1, gate) }));
    const asked = named.flatMap(({ gate, name }): [string, string][] => {
      const question = writeWhatGateIsAsked(gate, request);
      return [
        [name, question],
        [nameFolderOfProbe(name), question],
      ];
    });
    await this.forgetWhatIsNotAsked(folder, new Map(asked));
    await removeTemporaryFoldersLeftInRound(folder);
    for (const [indexInRound, { gate, name }] of named.entries()) {
      const dir = join(folder, name);
      const [program, ...args] = gate.command;
      if (program === undefined)
        return { kind: "failed", gate: gate.name, detail: "The gate has no command.", indexInRound };
      refuseToStartOnceGivenUp(gate, isGivenUp);
      const command = { program, args, timeoutMs: gate.timeoutMs };
      const result = await this.runGateOfRound({ request, gate, dir, command, hold });
      if (didGatePass(result)) continue;
      return { ...(await outcomeOfGateNotPassed(gate, result, join(dir, OUTPUT_FILE))), indexInRound };
    }
    return { kind: "passed" };
  }

  private async doesProbeWork(request: GateRequest, gate: GateOfRound, dir: string): Promise<boolean> {
    const hold = this.options.wrap?.(request);
    const result = await this.runForGate({ request, gate, dir, command: PROBE, hold });
    if (!result)
      throw new Error(`The probe for the gate ${gate.name} ended without saying how. Its folder is ${dir}.`);
    return didGatePass(result) && didProbePrintItsWord(await endOfOutput(join(dir, OUTPUT_FILE)));
  }

  async evidenceOfFailedGate(
    request: GateRequest,
    isGivenUp?: IsWaitGivenUp,
  ): Promise<GateEvidence | undefined> {
    const folder = this.folderOf(request.ref);
    const failed = findFailedGate(folder, request);
    if (!failed) return undefined;
    const { gate, name } = failed;
    const isInContainer = request.inContainer !== undefined;
    return gatherEvidence(failed, join(folder, name, OUTPUT_FILE), {
      isHeld: !gate.unheld && (isInContainer || this.options.wrap !== undefined),
      isInContainer,
      doesProbeWork: async () => {
        refuseToStartOnceGivenUp(gate, isGivenUp);
        return this.doesProbeWork(request, gate, join(folder, nameFolderOfProbe(name)));
      },
    });
  }

  async forgetRound(ref: EffectRef): Promise<void> {
    const folder = this.folderOf(ref);
    for (const dir of await endEveryGateOfRound(folder)) removeTemporaryFolderOfGate(dir);
    letOwnerRemoveFolder(folder);
    rmSync(folder, { recursive: true });
    const folderOfStream = dirname(folder);
    if (readdirSync(folderOfStream).length === 0) rmdirSync(folderOfStream);
  }

  /**
   * Ends a round for good: the gate that runs is ended with everything it started, and no other
   * gate of the round starts, now or later.
   */
  async stop(ref: EffectRef): Promise<void> {
    const wrong = explainTemporaryFoldersNotRemoved(await endEveryGateOfRound(this.folderOf(ref)));
    this.options.troubles?.tell(subjectOfTemporaryFoldersOfRound(ref), wrong);
  }

  /** The rounds that have a gate under way, whoever started them. */
  async underWay(): Promise<EffectRef[]> {
    const gates = await foldersOfJobsUnderWay(this.evidenceDir, GATE_DEPTH);
    const rounds = new Set(gates.map((gate) => dirname(gate)));
    return [...rounds].flatMap((round) => this.roundsNamedByFolder(round));
  }

  private roundsNamedByFolder(folder: string): EffectRef[] {
    const [streamName, roundName] = relative(this.evidenceDir, folder).split(sep);
    const stream = StreamIdSchema.safeParse(streamName);
    const id = EffectIdSchema.safeParse(roundName);
    return stream.success && id.success ? [{ stream: stream.data, id: id.data }] : [];
  }

  private tellWhatGateLeft(left: LeftByEndedJob): LeftByWork[] {
    const { folder } = left;
    if (left.kind === "failed")
      return [
        { kind: "failed", why: `What ended gates left in ${folder} may still be running: ${left.why}` },
      ];
    const start = `${relative(this.evidenceDir, folder)}:${left.start}`;
    return this.roundsNamedByFolder(folder).map((ref) => ({
      kind: "ended",
      work: { kind: "gates", ref },
      start,
      count: left.count,
    }));
  }

  async endProcessesLeftByEndedRounds(): Promise<LeftByWork[]> {
    const left = await endProcessesLeftByEndedJobs(this.evidenceDir, GATE_DEPTH);
    return left.flatMap((each) => this.tellWhatGateLeft(each));
  }

  async processesEndedAfterRound(round: EffectRef): Promise<LeftByWork[]> {
    const left = await processesEndedAfterJobs(this.folderOf(round), GATE_DEPTH_IN_ITS_ROUND);
    return left.flatMap((each) => this.tellWhatGateLeft(each));
  }
}
