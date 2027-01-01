import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { doPathsOverlap, type Isolation, isolationSchemaOnMachine } from "@boros/application";
import { type Policy, PolicySchema } from "@boros/kernel";
import { listFilesOfEveryStore } from "@boros/store-sqlite";
import { parse } from "yaml";
import { z } from "zod";
import {
  BACKUPS_FOLDER,
  DATABASE_FILE,
  KNOWN_PLACES_FOLDER,
  POLICY_FILE,
  WORKSPACES_FOLDER,
} from "../constants.ts";
import { type IsolationPathsToCome, readWrittenIsolation } from "./written-isolation.ts";

/**
 * Who carries out the work when the policy file does not say. The entry point is the one place that
 * knows which runtimes exist, so the default lives here and not in the kernel.
 *
 * The everyday work goes to a model that is fast and cheap. The plan, which every step then follows,
 * is written by a stronger one. A change that needs a review is read by that stronger one too, so
 * that a second reading is not the first one repeated. A step that the everyday model could not
 * finish is handed once to the strongest. A policy file that names its routes replaces all of
 * these: a route it leaves out is not filled in from here.
 */
export const DEFAULT_ROUTES = {
  plan: { runtime: "claude", model: "claude-opus-5-5", effort: "medium" },
  implement: { runtime: "claude", model: "claude-sonnet-5-5", effort: "medium" },
  review: { runtime: "claude", model: "claude-opus-5-5", effort: "high" },
  rescue: { runtime: "claude", model: "claude-fable-5-2", effort: "high" },
} as const;

/** What the owner tunes in the policy file: the rules of the work, and what a run may touch. */
export type Settings = {
  readonly policy: Policy;
  readonly isolation: Isolation;
  readonly isolationToCome: IsolationPathsToCome;
};

/** Folders of a home that hold keys and tokens. No run may read them. */
const SECRETS_AT_HOME = [
  ".ssh",
  ".gnupg",
  ".aws",
  ".azure",
  ".kube",
  ".docker",
  ".config/gh",
  ".config/gcloud",
  ".netrc",
  ".npmrc",
  ".pypirc",
  "Library/Keychains",
  ".okta",
  ".vault-token",
  ".terraform.d/credentials.tfrc.json",
  // Where the agents keep their own sign-in. The agent is started by its program, which reads
  // these itself: nothing that the agent runs or opens has a reason to.
  ".claude/.credentials.json",
  ".codex/auth.json",
];

/** Folders of a home that hold the life of a person and nothing a run needs. */
const PRIVATE_AT_HOME = ["Documents", "Desktop", "Downloads", "Pictures"];

const FileSchema = z.record(z.string(), z.unknown());

/** Turns the content of a policy file into settings. A key that boros does not know is refused. */
export function settingsFrom(content: unknown): Settings {
  const { isolation, ...policy } = FileSchema.parse(content ?? {});
  return {
    policy: PolicySchema.parse({ routes: DEFAULT_ROUTES, ...policy }),
    ...readWrittenIsolation(isolation ?? {}),
  };
}

/**
 * Reads the settings: the file that was named, or the policy file of the data folder when there is
 * one, or the defaults.
 */
export function loadSettings(dataDir: string, named?: string): Settings {
  const file = named ?? join(dataDir, POLICY_FILE);
  if (named === undefined && !existsSync(file)) return settingsFrom({});
  return settingsFrom(parse(readFileSync(file, "utf8")));
}

export function deniedOnThisMachine(home: string, dataDir: string): string[] {
  return [
    ...[...SECRETS_AT_HOME, ...PRIVATE_AT_HOME].map((name) => join(home, name)),
    ...listFilesOfEveryStore(join(dataDir, DATABASE_FILE)),
    join(dataDir, BACKUPS_FOLDER),
  ];
}

const NAME_OF_ANY_STREAM = "any-stream";

export function workspaceOfAnyStream(dataDir: string): string {
  return resolve(dataDir, WORKSPACES_FOLDER, NAME_OF_ANY_STREAM);
}

// why: boros reads a relative path from the folder it was started in, and the sandbox reads it again from the workspace of the command; held by "is never %s, which from a workspace would open %s"
export function foldersRelativePathsStartIn(dataDir: string): string[] {
  return [resolve(), workspaceOfAnyStream(dataDir)];
}

/** The name of the folder that holds the programs of an installation. */
const PROGRAMS_FOLDER = "bin";

/**
 * What a run on this machine may read besides its workspace, whatever the policy says: the
 * installation of the Node that runs boros, when it lies under the home of the user, as the ones of
 * a version manager do. The commands of a run find that `node` on their path. Where it can be run
 * and not looked at, a shell picks another `node`, and a tool that asks both ways gets two answers.
 * An installation that is the home itself, or holds it, is not offered: it would open everything.
 */
export function readableOnThisMachine(nodePath: string, home: string): string[] {
  const programs = dirname(nodePath);
  const installation = basename(programs) === PROGRAMS_FOLDER ? dirname(programs) : programs;
  return installation.startsWith(`${home}/`) ? [installation] : [];
}

/** What a machine adds to the isolation of a policy. */
export type MachineIsolation = {
  readonly home: string;
  readonly foldersRelativePathsStartIn: readonly string[];
  readonly repositories: readonly string[];
  /** What no run may read. The policy cannot take from this list. */
  readonly denied: readonly string[];
  /** What a run may read besides its workspace, unless something denies it. */
  readonly readable: readonly string[];
  readonly placeOf?: ((wholeName: string) => string | null) | undefined;
};

/**
 * The isolation of the policy, with what the machine denies and offers added. A denial wins: what
 * the machine offers to read is left out where it would open a path that is denied, and a path that
 * the policy itself opens against a denial is a mistake that is refused.
 */
export function isolationOn(policy: Isolation, machine: MachineIsolation): Isolation {
  const deniedReadPaths = [...new Set([...machine.denied, ...policy.deniedReadPaths])];
  const offered = machine.readable.filter(
    (path) => !deniedReadPaths.some((denied) => doPathsOverlap(path, denied)),
  );
  const readablePaths = [...new Set([...offered, ...policy.readablePaths])];
  return isolationSchemaOnMachine(machine).parse({ ...policy, deniedReadPaths, readablePaths });
}

export type InstallationToIsolate = {
  readonly dataDir: string;
  readonly machine: { readonly home: string; readonly execPath: string };
  readonly repositories: readonly string[];
  readonly placeOf?: MachineIsolation["placeOf"];
};

export function isolationOfInstallation(
  policy: Isolation,
  { dataDir, machine: { home, execPath }, repositories, placeOf }: InstallationToIsolate,
): Isolation {
  const protectedPaths = [...new Set([...policy.protectedPaths, join(dataDir, KNOWN_PLACES_FOLDER)])];
  return isolationOn(
    { ...policy, protectedPaths },
    {
      home,
      foldersRelativePathsStartIn: foldersRelativePathsStartIn(dataDir),
      repositories,
      denied: deniedOnThisMachine(home, dataDir),
      readable: readableOnThisMachine(execPath, home),
      placeOf,
    },
  );
}
