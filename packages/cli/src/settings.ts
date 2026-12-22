import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Isolation, IsolationSchema } from "@boros/application";
import { type Policy, PolicySchema } from "@boros/kernel";
import { parse } from "yaml";
import { z } from "zod";
import { DATABASE_FILE, POLICY_FILE } from "./constants.ts";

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
  // Where the agents keep their own sign-in. The agent is started by its program, which reads
  // these itself: nothing that the agent runs or opens has a reason to.
  ".claude/.credentials.json",
  ".codex/auth.json",
];

/** Folders of a home that hold the life of a person and nothing a run needs. */
const PRIVATE_AT_HOME = ["Documents", "Desktop", "Downloads", "Pictures"];

/** SQLite keeps the last writes of a database in files beside it. */
const DATABASE_SIDE_FILES = ["", "-wal", "-shm"];

const FileSchema = z.record(z.string(), z.unknown());

/** Turns the content of a policy file into settings. A key that boros does not know is refused. */
export function settingsFrom(content: unknown): Settings {
  const { isolation, ...policy } = FileSchema.parse(content ?? {});
  return {
    policy: PolicySchema.parse({ routes: DEFAULT_ROUTES, ...policy }),
    isolation: IsolationSchema.parse(isolation ?? {}),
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

/** What no run on this machine may read, whatever the policy says: secrets, private folders, the database. */
export function deniedOnThisMachine(home: string, dataDir: string): string[] {
  return [
    ...[...SECRETS_AT_HOME, ...PRIVATE_AT_HOME].map((name) => join(home, name)),
    ...DATABASE_SIDE_FILES.map((suffix) => join(dataDir, `${DATABASE_FILE}${suffix}`)),
  ];
}

/** The isolation of the policy, with what the machine denies added. The policy cannot take from that list. */
export function isolationOn(policy: Isolation, deniedByMachine: readonly string[]): Isolation {
  return { ...policy, deniedReadPaths: [...new Set([...deniedByMachine, ...policy.deniedReadPaths])] };
}
