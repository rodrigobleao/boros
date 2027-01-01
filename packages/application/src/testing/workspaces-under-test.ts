import { type CommitId, EffectIdSchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import type { Awaitable, Workspaces } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";

/** What the contract of the workspaces is given to work on, and what its cases share. */

export type WorkspacesUnderTest = {
  readonly workspaces: Workspaces;
  /**
   * A project whose trunk holds the files that the suite asked for. Where the repository is a real
   * one it names a remote, so that what a stream offers to the checks has where to go.
   */
  readonly project: ProjectConfig;
  /** Writes a file in a folder that the port answered, as a run does in its workspace. */
  write(folder: string, path: string, content: string): Awaitable<void>;
  remove(folder: string, path: string): Awaitable<void>;
  makeProgram(folder: string, path: string): Awaitable<void>;
  writeLink(folder: string, path: string, target: string): Awaitable<void>;
  /** What a file of such a folder says, or nothing when it is not there. */
  read(folder: string, path: string): Awaitable<string | undefined>;
  readPatch(patch: string): Awaitable<string>;
  /** Other work enters the trunk: someone changes a file of the project, from somewhere else. */
  moveTrunk(path: string, content: string): Awaitable<void>;
  moveTrunkBackTo(commit: CommitId): Awaitable<void>;
  /** The commit that the trunk is at. */
  trunk(): Awaitable<string>;
  /** The candidate of a stream that the remote holds for its checks, or nothing. */
  offered(stream: StreamId): Awaitable<string | undefined>;
  isReviewedKept(commit: CommitId): Awaitable<boolean>;
  messageOfLastSeal(stream: StreamId): Awaitable<string>;
};

/** Makes what is under test, for a project whose trunk holds the given files. */
export type MakeWorkspaces = (files: Readonly<Record<string, string>>) => Awaitable<WorkspacesUnderTest>;

/** What the project of every case starts with. */
export const STARTING_FILES = { "README.md": "A shop.\n", "prices.txt": "10\n" };

export const first: StreamId = StreamIdSchema.parse("stream-1");
export const second: StreamId = StreamIdSchema.parse("stream-2");
export const third: StreamId = StreamIdSchema.parse("stream-3");

/** The label of the seal that answers the nth ask of a stream, for its nth step. */
export function labelOf(ask: number) {
  return { ask, step: ask - 1, attempt: 1, title: `Do the step ${ask}` };
}

export function roundOf(n: number) {
  return EffectIdSchema.parse(`round-${n}`);
}

/** Writes files in the workspace of a stream as it is, and seals them as the step of the given ask. */
export async function sealed(
  under: WorkspacesUnderTest,
  stream: StreamId,
  files: Readonly<Record<string, string>>,
  ask = 1,
): Promise<CommitId> {
  const { path } = await under.workspaces.reopen(under.project, stream);
  for (const [file, content] of Object.entries(files)) await under.write(path, file, content);
  return under.workspaces.seal(under.project, stream, labelOf(ask));
}
