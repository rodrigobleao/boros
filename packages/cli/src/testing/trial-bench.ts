import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type InstallationRecord, recordMoveOfRuntime } from "@boros/application";
import { type CommitId, CommitIdSchema, InstantSchema } from "@boros/kernel";
import { SCHEMA_VERSION, SqliteStore } from "@boros/store-sqlite";
import { DATABASE_FILE, UPDATE_TRIAL_FILE } from "../constants.ts";
import { DATA_FOLDER_MODE } from "../installation/folders.ts";
import type { InstallationNamed } from "../installation/installation-flags.ts";
import { commitOf } from "../updates/commit.ts";
import { commandLineOfVersionIn } from "../updates/runtime-folders.ts";
import { openTrialOfUpdate, readTrialOfUpdate, type TrialOfUpdate } from "../updates/update-trial.ts";

const AUTHOR = ["-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false"];
const MOVED_AT = InstantSchema.parse(1);

export const FINDS_ALL_WELL =
  'console.log(JSON.stringify({ findings: [{ name: "disk", status: "ok", seen: "" }] }));';
export const SERVES_UNTIL_TOLD = `
  process.once("SIGTERM", () => { console.log("told to end"); process.exit(0); });
  setInterval(() => {}, 1000);
  console.log("serving");`;

export type StandIn = { readonly serve: string; readonly doctor?: string; readonly judge?: string };

export type TrialBench = {
  readonly root: string;
  readonly dataDir: string;
  readonly given: InstallationNamed;
  readonly folder: string;
  readonly previous: string;
  readonly discarded: string;
  readonly left: CommitId;
  readonly taken: CommitId;
  openStore(): SqliteStore;
  records(): Promise<InstallationRecord[]>;
  trial(): TrialOfUpdate | undefined;
  commits(): Record<"runtime" | "previous" | "discarded", CommitId | undefined>;
  remove(): void;
};

export function writeStandInVersion(
  folder: string,
  { serve, doctor = FINDS_ALL_WELL, judge }: StandIn,
): CommitId {
  const entry = commandLineOfVersionIn(folder);
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(
    entry,
    `import { appendFileSync, writeFileSync } from "node:fs";
const [command, ...flags] = process.argv.slice(2);
if (command === "serve") {${serve}
}
if (command === "doctor") {${doctor}
}
`,
  );
  if (judge !== undefined) writeFileSync(join(dirname(entry), "boros-on-trial.mjs"), judge);
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, ...AUTHOR, ...args]);
  git("init", "--quiet");
  git("add", ".");
  git("commit", "--quiet", "--allow-empty", "-m", folder);
  return CommitIdSchema.parse(commitOf(folder));
}

export async function openTrialBench(
  versions: { readonly previous?: StandIn; readonly taken?: StandIn } = {},
  limits: TrialOfUpdate["limits"] = { proveWithinMinutes: 7, maxEndsBeforeProof: 1 },
): Promise<TrialBench> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-on-trial-")));
  const folder = join(root, "boros");
  const previous = `${folder}.previous`;
  const discarded = `${folder}.discarded`;
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: DATA_FOLDER_MODE });
  const left = writeStandInVersion(previous, versions.previous ?? { serve: SERVES_UNTIL_TOLD });
  const taken = writeStandInVersion(folder, versions.taken ?? { serve: SERVES_UNTIL_TOLD });
  const openStore = () => new SqliteStore(join(dataDir, DATABASE_FILE));
  const store = openStore();
  await recordMoveOfRuntime({ store }, { left, taken, at: MOVED_AT });
  store.close();
  openTrialOfUpdate(dataDir, { folder, left, taken, limits, tablesOfLeft: SCHEMA_VERSION });
  return {
    root,
    dataDir,
    given: { dataDir, projectFiles: [], policyFile: undefined, listen: "127.0.0.1:8787" },
    folder,
    previous,
    discarded,
    left,
    taken,
    openStore,
    records: async () => {
      const opened = openStore();
      try {
        return await opened.transaction((tx) => tx.installationRecords());
      } finally {
        opened.close();
      }
    },
    trial: () => {
      if (statSync(join(dataDir, UPDATE_TRIAL_FILE), { throwIfNoEntry: false })?.isDirectory())
        return undefined;
      const read = readTrialOfUpdate(dataDir);
      return read.kind === "open" ? read.trial : undefined;
    },
    commits: () => ({
      runtime: commitOf(folder),
      previous: commitOf(previous),
      discarded: commitOf(discarded),
    }),
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}
