import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type InstallationRecord,
  type ProjectConfig,
  ProjectConfigSchema,
  type WorkStore,
} from "@boros/application";
import {
  handClock,
  RecordedTroubles,
  TEST_POLICY,
  TEST_PROJECT,
  testApplication,
} from "@boros/application/testing";
import { type CommitId, CommitIdSchema, type Policy, PolicySchema } from "@boros/kernel";
import { createRepository, pushedElsewhere } from "@boros/workspace-git/testing";
import { DATA_FOLDER_MODE } from "../installation/folders.ts";
import { commitOf } from "../updates/commit.ts";
import { type FollowedTrunk, type RuntimeOfBoros, SelfUpdates } from "../updates/self-updates.ts";
import { writeShellProgram } from "./programs.ts";
import { PASSED } from "./trunk-rehearsals.ts";

const LONGER_THAN_ANY_TEST_MS = 600_000;

const POLICY_WITH_LIMITS_OF_ITS_OWN = PolicySchema.parse({
  ...TEST_POLICY,
  updateTrial: { proveWithinMinutes: 7, maxEndsBeforeProof: 1 },
});

export function scriptThatAnswersFindings(...findings: readonly object[]): string {
  return `cat <<'ANSWER'\n${JSON.stringify({ canWork: true, findings })}\nANSWER`;
}

export function scriptOfRehearsal(script: string, scriptOfPlainDoctor = ":"): string {
  return `if [ "$3" = --rehearse ]; then\n${script}\nelse\n${scriptOfPlainDoctor}\nfi`;
}

const DOCTOR_THAT_FINDS_ALL_WELL = scriptOfRehearsal(scriptThatAnswersFindings(PASSED));

export type FakePrograms = {
  readonly git?: string;
  readonly pnpm?: string;
  readonly node?: string;
};

export type UpdateBench = {
  readonly root: string;
  readonly dataDir: string;
  readonly policy: Policy;
  readonly repository: string;
  readonly project: ProjectConfig;
  readonly running: CommitId;
  readonly runtime: RuntimeOfBoros;
  readonly copy: string;
  readonly mark: string;
  readonly store: WorkStore;
  readonly troubles: RecordedTroubles;
  writePrograms(scripts: FakePrograms): void;
  updates(followed?: Partial<FollowedTrunk>, limits?: Partial<RuntimeOfBoros["timeoutsMs"]>): SelfUpdates;
  look(followed?: Partial<FollowedTrunk>, limits?: Partial<RuntimeOfBoros["timeoutsMs"]>): Promise<void>;
  commitToTrunk(content: string, branch?: string): Promise<CommitId>;
  callsOfPrograms(): string[];
  records(): Promise<InstallationRecord[]>;
  filesOfRuntime(): Record<string, string>;
  remove(): void;
};

function filesUnder(folder: string): Record<string, string> {
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) =>
    entry.isFile(),
  );
  const paths = files.map((file) => join(file.parentPath, file.name)).sort();
  return Object.fromEntries(paths.map((path) => [path, readFileSync(path, "latin1")]));
}

export async function openUpdateBench(): Promise<UpdateBench> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-updates-")));
  const repository = await createRepository(root, { "said.txt": "old\n" });
  const folder = join(root, "boros");
  execFileSync("git", ["clone", "--quiet", repository, folder]);
  const running = CommitIdSchema.parse(commitOf(folder));
  const project = ProjectConfigSchema.parse({ ...TEST_PROJECT, repository });
  const troubles = new RecordedTroubles();
  const policy = POLICY_WITH_LIMITS_OF_ITS_OWN;
  const app = testApplication({ troubles, clock: handClock(), policy });
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: DATA_FOLDER_MODE });

  const programs = join(root, "programs");
  const calls = join(root, "calls");
  mkdirSync(programs);
  const writeCountedProgram = (name: string, script: string): string =>
    writeShellProgram(
      programs,
      name,
      `{ printf '%s in %s:' ${name} "$(pwd -P)"; printf ' <%s>' "$@"; echo; } >> '${calls}'\n${script}`,
    );
  const writePrograms = ({
    git = 'exec git "$@"',
    pnpm = "exit 0",
    node = DOCTOR_THAT_FINDS_ALL_WELL,
  }: FakePrograms) => ({
    git: writeCountedProgram("git", git),
    pnpm: writeCountedProgram("pnpm", pnpm),
    node: writeCountedProgram("node", node),
  });

  const runtime: RuntimeOfBoros = {
    folder,
    ...writePrograms({}),
    timeoutsMs: {
      take: LONGER_THAN_ANY_TEST_MS,
      install: LONGER_THAN_ANY_TEST_MS,
      doctor: LONGER_THAN_ANY_TEST_MS,
      rehearsal: LONGER_THAN_ANY_TEST_MS,
    },
  };
  const updates: UpdateBench["updates"] = (followed = {}, limits = {}) =>
    new SelfUpdates(
      app,
      { project, running, dataDir, doctorFlags: [], rehearsalFlags: [], ...followed },
      { ...runtime, timeoutsMs: { ...runtime.timeoutsMs, ...limits } },
    );
  const copy = join(root, "boros.next");

  return {
    root,
    dataDir,
    policy,
    repository,
    project,
    running,
    runtime,
    copy,
    mark: join(copy, ".git", "boros-ready"),
    store: app.store,
    troubles,
    writePrograms,
    updates,
    look: (followed, limits) => updates(followed, limits).lookAtFollowedTrunk(new AbortController().signal),
    commitToTrunk: async (content, branch) =>
      CommitIdSchema.parse(await pushedElsewhere(root, repository, "said.txt", content, branch)),
    callsOfPrograms: () => (existsSync(calls) ? readFileSync(calls, "utf8").trimEnd().split("\n") : []),
    records: async () => app.store.transaction((tx) => tx.installationRecords()),
    filesOfRuntime: () => filesUnder(folder),
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

export function putFileAt(folder: string, name: string, content: string): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), content);
}
