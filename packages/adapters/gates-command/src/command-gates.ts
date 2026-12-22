import { closeSync, fstatSync, openSync, readSync } from "node:fs";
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
  runCommand,
  stopJob,
  stopMarkOf,
} from "@boros/jobs";
import { EffectIdSchema, type GateOutcome, MAX_GATE_DETAIL_CHARS, StreamIdSchema } from "@boros/kernel";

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

/** The end of a file, without reading the rest of it. */
function tailOf(path: string): string {
  let file: number;
  try {
    file = openSync(path, "r");
  } catch {
    return "";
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

/**
 * Gates that are commands of the project. They run in order in the workspace, and the first one
 * that fails ends the round. Each command runs as a job in a folder of its own, which keeps what it
 * printed as evidence. Asked again under the same name, a round goes on from where it was: a gate
 * that ended is not run again, and one still running is waited for.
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

  async run(request: GateRequest): Promise<GateOutcome> {
    const folder = this.folderOf(request.ref);
    const hold = await this.holdFor(request);
    for (const [index, gate] of request.gates.entries()) {
      const dir = join(folder, folderNameOf(index + 1, gate));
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
