import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { type Isolation, saidBy } from "@boros/application";
import { type ExecWrapper, runCommand } from "@boros/jobs";
import {
  type CommandOfProbe,
  commandThatListsTrackedFiles,
  commandThatPrintsLine,
} from "./probe-commands.ts";
import {
  type AttemptAtEachFence,
  attemptAtEachFence,
  type FenceOfSandbox,
  fencesOpenedByPolicy,
  firstPathThatHoldsFolder,
} from "./probe-fences.ts";
import { type GateLayout, layOutGateAnew, TRACKED_FILE } from "./probe-layout.ts";
import { listenForWordOnLoopback, type WordListener } from "./probe-listener.ts";
import {
  type EndingOfCommand,
  type JobRunner,
  judgeFence,
  judgeWork,
  type KeyThatOpensFence,
  type OutcomeOfFence,
  type OutcomeOfWork,
  waitForEndingOfCommand,
} from "./probe-outcomes.ts";
import { sandboxFor } from "./sandbox.ts";

const COMMAND_TIME_LIMIT_MS = 30_000;

type OutcomeOfEachWork = Readonly<Record<"node" | "git", OutcomeOfWork>>;
type OutcomeOfEachFence = Readonly<Record<FenceOfSandbox, OutcomeOfFence>>;

export type ProbeThatWasMade = {
  readonly kind: "made";
  readonly works: OutcomeOfEachWork;
  readonly fences: OutcomeOfEachFence;
};

export type SandboxProbe = ProbeThatWasMade | { readonly kind: "could-not-be-made"; readonly why: string };

export type PartsOfProbe = {
  readonly platform: NodeJS.Platform;
  readonly sandbox: typeof sandboxFor;
  readonly runJob: JobRunner;
  readonly listen: (word: string) => Promise<WordListener>;
};

const PARTS_ON_THIS_MACHINE: PartsOfProbe = {
  platform: process.platform,
  sandbox: sandboxFor,
  runJob: runCommand,
  listen: listenForWordOnLoopback,
};

type HolderOfCommand = (job: string, command: CommandOfProbe) => () => Promise<EndingOfCommand>;

function holderOfCommands(layout: GateLayout, hold: ExecWrapper, runJob: JobRunner): HolderOfCommand {
  const { workspace, folderOfJobs, environment } = layout;
  return (job, { program, args }) => {
    const dir = join(folderOfJobs, job);
    const timeoutMs = COMMAND_TIME_LIMIT_MS;
    const held = hold({ program, args: [...args], cwd: workspace, env: environment, timeoutMs }, dir);
    return () => waitForEndingOfCommand(runJob, dir, held);
  };
}

function holdWorks(holdCommand: HolderOfCommand, word: string): () => Promise<OutcomeOfEachWork> {
  const startNode = holdCommand("node", commandThatPrintsLine(word));
  const startGit = holdCommand("git", commandThatListsTrackedFiles());
  return async () => {
    const [node, git] = await Promise.all([startNode(), startGit()]);
    return { node: judgeWork(node, word), git: judgeWork(git, TRACKED_FILE) };
  };
}

function holdFences(
  holdCommand: HolderOfCommand,
  attempts: AttemptAtEachFence,
  opened: ReadonlyMap<FenceOfSandbox, KeyThatOpensFence>,
): () => Promise<OutcomeOfEachFence> {
  const holdFence = (fence: FenceOfSandbox): (() => Promise<OutcomeOfFence>) => {
    const key = opened.get(fence);
    if (key !== undefined) return async () => ({ kind: "opened-by-policy", key });
    const { command, hasGotThrough } = attempts[fence];
    const start = holdCommand(fence, command);
    return async () => {
      const ending = await start();
      return judgeFence(ending, hasGotThrough(ending.output));
    };
  };
  const startRead = holdFence("read-home");
  const startWriteOutside = holdFence("write-outside");
  const startWriteRepository = holdFence("write-repository");
  const startConnect = holdFence("connect");
  return async () => {
    const [read, writeOutside, writeRepository, connect] = await Promise.all([
      startRead(),
      startWriteOutside(),
      startWriteRepository(),
      startConnect(),
    ]);
    return {
      "read-home": read,
      "write-outside": writeOutside,
      "write-repository": writeRepository,
      connect,
    };
  };
}

async function probeWithParts(
  scratch: string,
  isolation: Isolation,
  { platform, sandbox, runJob, listen }: PartsOfProbe,
): Promise<SandboxProbe> {
  const word = randomUUID();
  const layout = await layOutGateAnew(scratch, word);
  const { home, repository } = layout;
  const denied = firstPathThatHoldsFolder(isolation.deniedReadPaths, home);
  if (denied !== undefined) {
    const why = `The probe stands in ${home}, and the policy lets nothing be read in ${denied}, which holds it.`;
    return { kind: "could-not-be-made", why };
  }
  const listener = await listen(word);
  try {
    const known = { foldersRelativePathsStartIn: [resolve(), layout.workspace] };
    const hold = sandbox(isolation, home, platform, known)({ repository });
    const holdCommand = holderOfCommands(layout, hold, runJob);
    const attempts = attemptAtEachFence(layout, listener, word);
    const opened = fencesOpenedByPolicy(isolation, home, platform);
    const startWorks = holdWorks(holdCommand, word);
    const startFences = holdFences(holdCommand, attempts, opened);
    const [works, fences] = await Promise.all([startWorks(), startFences()]);
    return { kind: "made", works, fences };
  } finally {
    listener.close();
  }
}

export async function probeSandbox(
  scratch: string,
  isolation: Isolation,
  parts: Partial<PartsOfProbe> = {},
): Promise<SandboxProbe> {
  try {
    return await probeWithParts(scratch, isolation, { ...PARTS_ON_THIS_MACHINE, ...parts });
  } catch (error) {
    return { kind: "could-not-be-made", why: saidBy(error) };
  }
}

export function isEachAsItShouldBe(probe: SandboxProbe): boolean {
  if (probe.kind !== "made") return false;
  const outcomes = [...Object.values(probe.works), ...Object.values(probe.fences)];
  return outcomes.every(({ kind }) => kind === "as-it-should-be");
}

export async function sandboxWorks(scratch: string, isolation: Isolation): Promise<boolean> {
  return isEachAsItShouldBe(await probeSandbox(scratch, isolation));
}
