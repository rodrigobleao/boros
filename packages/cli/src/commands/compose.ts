import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Application,
  type Clock,
  type Isolation,
  isTroubleStillShown,
  type KnownPlacesOfRun,
  NO_PLACE_KNOWN,
  type OpenTrouble,
  type ProjectConfig,
  type Troubles,
  type UnderWay,
  type Work,
} from "@boros/application";
import { BuiltinCodeMap } from "@boros/code-map-builtin";
import { checkContainer, containerFor } from "@boros/container-docker";
import { CommandGates } from "@boros/gates-command";
import { type ExecWrapper, nodeJob, PathLeadsElsewhere } from "@boros/jobs";
import { InstantSchema, type Policy, type StartConditions } from "@boros/kernel";
import { WebhookNotifier } from "@boros/notices-webhook";
import { ProcessRuntime } from "@boros/runtime-process";
import { sandboxFor } from "@boros/sandbox-srt";
import { readOpenTroublesWithoutWriting, SqliteStore } from "@boros/store-sqlite";
import { CheckoutOfBoros, GitWorkspaces, type OtherBoros } from "@boros/workspace-git";
import { DATABASE_FILE, EVIDENCE_FOLDER, RUNS_FOLDER, WORKSPACES_FOLDER } from "../constants.ts";
import { partsOf } from "../doctor/doctor-parts.ts";
import { VolumeDisk } from "../installation/disk.ts";
import type { Machine } from "../installation/doctor-files.ts";
import { makeDataFolder } from "../installation/folders.ts";
import { rehearsalTurnsIn } from "../installation/instance-lock.ts";
import { withGitHub } from "../installation/issues.ts";
import { isolationWithPlacesKept, type PlacesKept } from "../installation/known-places.ts";
import { policyHashOf } from "../installation/policy-hash.ts";
import { loadSettings, type Settings } from "../installation/settings.ts";
import { keptFor, quotasFrom } from "../reports/quota.ts";
import { DEFAULT_LISTEN } from "../service/serve.ts";
import { thisMachine } from "../service/service.ts";
import { IDS } from "../shared/ids.ts";
import { TroublesSaidOnce } from "../shared/troubles.ts";
import { commitOf, THIS_BOROS } from "../updates/commit.ts";

/** The entry point of the process that carries out one run. */
const RUNNER_MAIN = fileURLToPath(new URL("../runner-main.ts", import.meta.url));

/** How to work, by kind of run: one short text each, in the folder of skills. */
function skill(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../../skills/${name}.md`, import.meta.url)), "utf8");
}

/** The runs and the gates as one list of what is under way, each ended by the adapter that started it. */
export function underWayOf(runtime: ProcessRuntime, gates: CommandGates): UnderWay {
  return {
    stop: (work) => (work.kind === "run" ? runtime.stop(work.ref) : gates.stop(work.ref)),
    endForNow: ({ kind, ref }) => (kind === "run" ? runtime.endForNow(ref) : gates.endForNow(ref)),
    wasEndedForNow: ({ kind, ref }) =>
      kind === "run" ? runtime.wasEndedForNow(ref) : gates.wasEndedForNow(ref),
    list: async () => [
      ...(await runtime.underWay()).map((ref): Work => ({ kind: "run", ref })),
      ...(await gates.underWay()).map((ref): Work => ({ kind: "gates", ref })),
    ],
    listRunsUnderWayOfStream: (stream) => runtime.listRunsUnderWayOfStream(stream),
    endProcessesLeftByEndedWork: async () => [
      ...(await runtime.endProcessesLeftByEndedRuns()),
      ...(await gates.endProcessesLeftByEndedRounds()),
    ],
    processesEndedAfterWork: ({ kind, ref }) =>
      kind === "run" ? runtime.processesEndedAfterRun(ref) : gates.processesEndedAfterRound(ref),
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
  readonly troubles?: Troubles | undefined;
  readonly otherBoros?: OtherBoros | undefined;
};

type WorkspacesAndGates = {
  readonly workspaces: GitWorkspaces;
  readonly gates: CommandGates;
  readonly isolation: Isolation;
  readonly knownPlaces: KnownPlacesOfRun;
};

export function makeWorkspacesOfDataFolder({
  dataDir,
  troubles,
  otherBoros,
}: Pick<DataFolderToWorkIn, "dataDir" | "troubles" | "otherBoros">): GitWorkspaces {
  const workspacesDir = join(dataDir, WORKSPACES_FOLDER);
  return new GitWorkspaces(workspacesDir, undefined, undefined, undefined, troubles, otherBoros);
}

function startNoCommand(why: string): ExecWrapper {
  return (spec) => ({
    ...spec,
    makeFolderReady: () => {
      throw new PathLeadsElsewhere(why);
    },
  });
}

function chooseHoldersOfCommands(isolation: Isolation, home: string, kept: PlacesKept) {
  if (kept.kind === "unusable") {
    const refuseToStart = () => startNoCommand(kept.why);
    return { inSandbox: refuseToStart, inContainer: refuseToStart };
  }
  return { inSandbox: sandboxFor(isolation, home, process.platform, kept), inContainer: containerFor };
}

function placesToCarryInRequests(kept: PlacesKept): KnownPlacesOfRun {
  if (kept.kind === "unusable") return NO_PLACE_KNOWN;
  const { places, recordOfPlaces } = kept;
  return { places, recordOfPlaces };
}

export function makeWorkspacesAndGates(
  { dataDir, projects, isolationOfPolicy, troubles, otherBoros }: DataFolderToWorkIn,
  machine: Machine = { home: homedir(), execPath: process.execPath },
): WorkspacesAndGates {
  // why: a round names only the repository of its own project, and a gate may not write the one of another project either; held by "are each opened the repository of their own project to read and not the one of another, and may write neither"
  const repositories = projects.map((each) => each.repository);
  const { isolation: onThisMachine, kept } = isolationWithPlacesKept(isolationOfPolicy, {
    dataDir,
    machine,
    repositories,
  });
  const isolation = { ...onThisMachine, protectedPaths: [...onThisMachine.protectedPaths, ...repositories] };
  const evidenceDir = join(dataDir, EVIDENCE_FOLDER);
  const { inSandbox, inContainer } = chooseHoldersOfCommands(isolation, machine.home, kept);
  const held = isolation.gates === "sandboxed" ? { wrap: inSandbox } : {};
  return {
    workspaces: makeWorkspacesOfDataFolder({ dataDir, troubles, otherBoros }),
    gates: new CommandGates(evidenceDir, {
      ...held,
      inContainer: { check: checkContainer, wrap: inContainer },
      troubles,
    }),
    isolation,
    knownPlaces: placesToCarryInRequests(kept),
  };
}

export function openStoreIn(dataDir: string): SqliteStore {
  return new SqliteStore(join(dataDir, DATABASE_FILE));
}

/**
 * Builds the application with real adapters. This is the only place that knows which adapter
 * stands behind each port.
 */
export function compose({ dataDir, project, others, settings, listen }: Installation): Application {
  makeDataFolder(dataDir);
  const projects = [project, ...(others ?? [])];
  const { policy, isolation: tuned, isolationToCome } = settings ?? loadSettings(dataDir);
  // One for all: the troubles of the issues and of the runs are said on the error output with the others, each once.
  const troubles = new TroublesSaidOnce();
  const { workspaces, gates, isolation, knownPlaces } = makeWorkspacesAndGates({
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
    store: openStoreIn(dataDir),
    clock: CLOCK,
    ids: IDS,
    policy,
    startConditions: startConditionsUnder(policy),
    projects: { find: (id) => projects.find((each) => each.id === id), all: () => projects },
    runtime,
    workspaces,
    codeOfBoros: new CheckoutOfBoros(THIS_BOROS),
    gates,
    rehearsalTurns: rehearsalTurnsIn(dataDir),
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
      interview: skill("interview"),
      issues: skill("issues"),
    },
    isolation,
    writtenIsolation: { isolation: tuned, isolationToCome },
    knownPlaces,
    parts: partsOf(dataDir, listen ?? DEFAULT_LISTEN),
  };
}

export function withPartsOfServing(app: Application, dataDir: string, listen: string): Application {
  return { ...app, parts: partsOf(dataDir, listen, thisMachine(), process.env, true) };
}

export function listTroublesKeptIn(dataDir: string): OpenTrouble[] {
  const now = CLOCK.now();
  const kept = readOpenTroublesWithoutWriting(join(dataDir, DATABASE_FILE));
  return kept.filter((trouble) => isTroubleStillShown(trouble, now));
}
