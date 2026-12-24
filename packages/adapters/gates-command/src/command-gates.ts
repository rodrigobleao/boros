import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
  type EffectRef,
  type GateRequest,
  type GateRunner,
  type GateSpec,
  PATCH_VARIABLE,
} from "@boros/application";
import {
  type ExecResult,
  type ExecWrapper,
  foldersIn,
  isUnderWay,
  markStopped,
  OUTPUT_FILE,
  removeByWayOf,
  runCommand,
  stopJob,
  stopMarkOf,
} from "@boros/jobs";
import {
  EffectIdSchema,
  type GateOutcome,
  MAX_GATE_DETAIL_CHARS,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";

/** What a gate may see of the environment of boros. Nothing else is passed on, secrets least of all. */
const PASSED_ON = ["PATH", "HOME", "TMPDIR", "LANG"];

/** A character takes at most four bytes, so this many bytes hold the end of the output that is kept. */
const TAIL_BYTES = MAX_GATE_DETAIL_CHARS * 4;

function environment(): Record<string, string> {
  const entries = PASSED_ON.flatMap((name) => {
    const value = process.env[name];
    return value === undefined ? [] : [[name, value]];
  });
  return Object.fromEntries(entries);
}

/**
 * Where a command of the round finds the change of the stream, when the round has one. It is said
 * last, so that no variable of the project can point the command somewhere else.
 */
function changeOf(request: GateRequest): Record<string, string> {
  // unobservable: a variable that holds nothing is not handed to a program, so both ways are the same to it
  return request.patch === undefined ? {} : { [PATCH_VARIABLE]: request.patch };
}

/** The code the system gives when a path is not there. */
const ABSENT_CODE = "ENOENT";

/** Whether a failure of the system says that the path is not there. */
function isAbsence(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === ABSENT_CODE;
}

/** The end of a file, without reading the rest of it. Nothing when it is not there. */
function tailOf(path: string): string {
  let file: number;
  try {
    file = openSync(path, "r");
  } catch (error) {
    // An output that cannot be read is evidence lost: an empty detail would hide that it is.
    if (isAbsence(error)) return "";
    throw error;
  }
  try {
    const { size } = fstatSync(file);
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    readSync(file, buffer, 0, length, size - length);
    return buffer.toString("utf8");
  } finally {
    closeSync(file);
  }
}

/** How the command ended, in the words a person would use. */
function endingOf(gate: GateSpec, result: ExecResult): string {
  if (result.startError !== undefined) return `could not start: ${result.startError}`;
  if (result.timedOut) return `stopped after ${gate.timeoutMs} ms`;
  return `exit code ${result.exitCode}`;
}

/** What a failed gate printed last, and how it ended, within what an event may hold. */
function detailOf(output: string, ending: string): string {
  const room = MAX_GATE_DETAIL_CHARS - ending.length - 1;
  return `${output.trimEnd().slice(-room)}\n${ending}`;
}

function folderNameOf(position: number, gate: GateSpec): string {
  return `${position}-${gate.name.replaceAll(/[^A-Za-z0-9_-]/g, "-")}`;
}

/** The file in the folder of a gate that says what was asked of it. By it a round knows its own gates. */
const ASKED_FILE = "asked.json";

/** What that file holds once nobody asks for the gate. No request says the same. */
const ASKED_BY_NO_ONE = "";

/**
 * What a round asks of a gate, as a text that is the same whenever the same is asked: the command,
 * its time limit, the variables of the project and the container. The position and the name are in
 * the name of the folder.
 */
function askedOf(gate: GateSpec, request: GateRequest): string {
  return JSON.stringify([gate.command, gate.timeoutMs, request.environment, request.inContainer?.container]);
}

/** What a file says. Nothing when it is not there. */
function textOf(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    // A file that cannot be read would be taken for another question, and the answer of the gate thrown away.
    if (isAbsence(error)) return undefined;
    throw error;
  }
}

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
  readonly wrap?: ExecWrapper;
  /** The way to run a round in a container, for the projects that ask for one. */
  readonly inContainer?: ContainerRunner;
  /** The longest that a round goes without looking at a command it waits for. */
  readonly slowestPollMs?: number;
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
    if (!request.inContainer) return this.options.wrap;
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
      } else if (textOf(join(dir, ASKED_FILE)) !== now) {
        await endForGood(dir);
        rmSync(dir, { recursive: true });
      }
    }
  }

  async run(request: GateRequest): Promise<GateOutcome> {
    const folder = this.folderOf(request.ref);
    const hold = await this.holdFor(request);
    const named = request.gates.map((gate, index) => ({ gate, name: folderNameOf(index + 1, gate) }));
    await this.forgetWhatIsNotAsked(
      folder,
      new Map(named.map(({ gate, name }) => [name, askedOf(gate, request)])),
    );
    for (const { gate, name } of named) {
      const dir = join(folder, name);
      const [program, ...args] = gate.command;
      if (program === undefined)
        return { kind: "failed", gate: gate.name, detail: "The gate has no command." };
      const spec = {
        program,
        args,
        cwd: request.workspace.path,
        env: { ...environment(), ...request.environment, ...changeOf(request) },
        timeoutMs: gate.timeoutMs,
      };
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, ASKED_FILE), askedOf(gate, request));
      const held = hold?.(spec, dir) ?? spec;
      // Every gate of the round shares the mark of the round, so that stopping the round stops them all.
      const result = await runCommand(dir, held, this.options.slowestPollMs, stopMarkOf(folder));
      if (!result) throw new Error(`The gate ${gate.name} ended without saying how. Its folder is ${dir}.`);
      if (result.exitCode === 0 && !result.timedOut) continue;
      const detail = detailOf(tailOf(join(dir, OUTPUT_FILE)), endingOf(gate, result));
      return { kind: "failed", gate: gate.name, detail };
    }
    return { kind: "passed" };
  }

  /**
   * Ends a round for good: the gate that runs is ended with everything it started, and no other
   * gate of the round starts, now or later.
   */
  async stop(ref: EffectRef): Promise<void> {
    const folder = this.folderOf(ref);
    markStopped(folder);
    for (const gate of foldersIn(folder)) await stopJob(join(folder, gate));
  }

  /** The folder that holds the evidence of every round of a stream, and nothing of another. */
  folderOfStream(stream: StreamId): string {
    return join(this.evidenceDir, StreamIdSchema.parse(stream));
  }

  /**
   * Removes for good the evidence of every round of a stream, with what its gates left in their
   * folders, by way of `aside`, a place outside the folder of the evidence: whoever looks for gates
   * finds all of a round or nothing. It may be asked again, and finishes a removal that was cut
   * short. No other stream is touched.
   */
  removeStream(stream: StreamId, aside: string): void {
    removeByWayOf(this.folderOfStream(stream), aside);
  }

  /** The rounds that have a gate under way, whoever started them. */
  async underWay(): Promise<EffectRef[]> {
    const found: EffectRef[] = [];
    for (const streamName of foldersIn(this.evidenceDir)) {
      for (const roundName of foldersIn(join(this.evidenceDir, streamName))) {
        const stream = StreamIdSchema.safeParse(streamName);
        const id = EffectIdSchema.safeParse(roundName);
        if (!stream.success || !id.success) continue;
        const round = join(this.evidenceDir, streamName, roundName);
        const gates = await Promise.all(foldersIn(round).map((gate) => isUnderWay(join(round, gate))));
        if (gates.some(Boolean)) found.push({ stream: stream.data, id: id.data });
      }
    }
    return found;
  }
}
