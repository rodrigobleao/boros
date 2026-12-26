import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  Application,
  Clock,
  Isolation,
  ProjectConfig,
  Troubles,
  UnderWay,
  Work,
} from "@boros/application";
import { BuiltinCodeMap } from "@boros/code-map-builtin";
import { checkContainer, containerFor } from "@boros/container-docker";
import { CommandGates } from "@boros/gates-command";
import { nodeJob } from "@boros/jobs";
import { InstantSchema, type Policy, type StartConditions } from "@boros/kernel";
import { WebhookNotifier } from "@boros/notices-webhook";
import { ProcessRuntime } from "@boros/runtime-process";
import { sandboxFor } from "@boros/sandbox-srt";
import { SqliteStore } from "@boros/store-sqlite";
import { GitWorkspaces } from "@boros/workspace-git";
import { commitOf } from "./commit.ts";
import { DATABASE_FILE, EVIDENCE_FOLDER, RUNS_FOLDER, WORKSPACES_FOLDER } from "./constants.ts";
import { VolumeDisk } from "./disk.ts";
import type { Machine } from "./doctor-files.ts";
import { partsOf } from "./doctor-parts.ts";
import { makeDataFolder } from "./folders.ts";
import { IDS } from "./ids.ts";
import { withGitHub } from "./issues.ts";
import { policyHashOf } from "./policy-hash.ts";
import { keptFor, quotasFrom } from "./quota.ts";
import { DEFAULT_LISTEN } from "./serve.ts";
import { thisMachine } from "./service.ts";
import {
  deniedOnThisMachine,
  isolationOn,
  loadSettings,
  readableOnThisMachine,
  type Settings,
} from "./settings.ts";
import { TroublesSaidOnce } from "./troubles.ts";

/** The entry point of the process that carries out one run. */
const RUNNER_MAIN = fileURLToPath(new URL("./runner-main.ts", import.meta.url));

/** How to work, by kind of run: one short text each, in the folder of skills. */
function skill(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../skills/${name}.md`, import.meta.url)), "utf8");
}

/** The runs and the gates as one list of what is under way, each ended by the adapter that started it. */
export function underWayOf(runtime: ProcessRuntime, gates: CommandGates): UnderWay {
  return {
    stop: (work) => (work.kind === "run" ? runtime.stop(work.ref) : gates.stop(work.ref)),
    list: async () => [
      ...(await runtime.underWay()).map((ref): Work => ({ kind: "run", ref })),
      ...(await gates.underWay()).map((ref): Work => ({ kind: "gates", ref })),
    ],
  };
}

export type Installation = {
  readonly dataDir: string;
  readonly project: ProjectConfig;
  /** The other projects that this boros works on, when it serves more than one. */
  readonly others?: readonly ProjectConfig[];
  /** The settings to work under. Read from the data folder when not given. */
  readonly settings?: Settings;
  /** The address that boros is told to listen on, which the look at the installation says. The default when not given. */
  readonly listen?: string;
};

/** The clock of the machine: the one place of boros that reads the time. */
export const CLOCK: Clock = { now: () => InstantSchema.parse(Date.now()) };

function startConditionsUnder(policy: Policy): StartConditions {
  const borosCommit = commitOf();
  return { policyHash: policyHashOf(policy), ...(borosCommit === undefined ? {} : { borosCommit }) };
}

type DataFolderToWorkIn = {
  readonly dataDir: string;
  readonly projects: readonly ProjectConfig[];
  readonly isolationOfPolicy: Isolation;
  readonly troubles?: Troubles;
};

type WorkspacesAndGates = {
  readonly workspaces: GitWorkspaces;
  readonly gates: CommandGates;
  readonly isolation: Isolation;
};

export function makeWorkspacesAndGates(
  { dataDir, projects, isolationOfPolicy, troubles }: DataFolderToWorkIn,
  machine: Machine = { home: homedir(), execPath: process.execPath },
): WorkspacesAndGates {
  const onThisMachine = isolationOn(isolationOfPolicy, {
    denied: deniedOnThisMachine(machine.home, dataDir),
    readable: readableOnThisMachine(machine.execPath, machine.home),
  });
  const repositories = projects.map((project) => project.repository);
  // why: one sandbox holds the gates of all the projects, so it has to keep each of them from the repositories of the others; held by "are all kept from writing in the repository of any project"
  const isolation = { ...onThisMachine, protectedPaths: [...onThisMachine.protectedPaths, ...repositories] };
  const held = isolation.gates === "sandboxed" ? { wrap: sandboxFor(isolation, machine.home) } : {};
  const inContainer = { check: checkContainer, wrap: containerFor };
  const workspacesDir = join(dataDir, WORKSPACES_FOLDER);
  return {
    workspaces: new GitWorkspaces(workspacesDir, undefined, undefined, undefined, troubles),
    gates: new CommandGates(join(dataDir, EVIDENCE_FOLDER), { ...held, inContainer }),
    isolation,
  };
}

/**
 * Builds the application with real adapters. This is the only place that knows which adapter
 * stands behind each port.
 */
export function compose({ dataDir, project, others, settings, listen }: Installation): Application {
  makeDataFolder(dataDir);
  const projects = [project, ...(others ?? [])];
  const { policy, isolation: tuned } = settings ?? loadSettings(dataDir);
  // One for all: the troubles of the issues and of the runs are said on the error output with the others, each once.
  const troubles = new TroublesSaidOnce();
  const { workspaces, gates, isolation } = makeWorkspacesAndGates({
    dataDir,
    projects,
    isolationOfPolicy: tuned,
    troubles,
  });
  const runtime = new ProcessRuntime(
    join(dataDir, RUNS_FOLDER),
    (dir) => nodeJob(RUNNER_MAIN, [dir]),
    undefined,
    troubles,
  );
  // The map of a project is made from the files that git tracks in a workspace: nothing that the project ignores.
  const codeMap = new BuiltinCodeMap((of, workspace) => workspaces.tracked(of, workspace.stream));
  return {
    store: new SqliteStore(join(dataDir, DATABASE_FILE)),
    clock: CLOCK,
    ids: IDS,
    policy,
    startConditions: startConditionsUnder(policy),
    projects: { find: (id) => projects.find((each) => each.id === id), all: () => projects },
    runtime,
    workspaces,
    gates,
    underWay: underWayOf(runtime, gates),
    ...withGitHub(new WebhookNotifier(), troubles),
    codeMap,
    troubles,
    quotas: keptFor(quotasFrom(), CLOCK),
    // The volume of the data folder holds the workspaces, the evidence and the database together.
    disk: new VolumeDisk(dataDir),
    skills: {
      plan: skill("plan"),
      implement: skill("implement"),
      review: skill("review"),
      propose: skill("propose"),
      diagnose: skill("diagnose"),
    },
    isolation,
    parts: partsOf(dataDir, listen ?? DEFAULT_LISTEN),
  };
}

export function withPartsOfServing(app: Application, dataDir: string, listen: string): Application {
  return { ...app, parts: partsOf(dataDir, listen, thisMachine(), process.env, true) };
}
