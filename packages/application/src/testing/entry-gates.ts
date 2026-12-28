import { type CommitId, type Policy, PolicySchema } from "@boros/kernel";
import { type ProjectConfig, ProjectConfigSchema } from "../project/project.ts";
import { ChecksWithTrunkReadApart, PROJECT_CHECKED_ONCE_WHOLE } from "./checked-projects.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "./fakes.ts";
import type { FakeGate } from "./gate-rounds.ts";
import { FakeRecords } from "./records.ts";
import { stream } from "./requests.ts";

const UNHELD_GATE = { name: "sandbox", command: ["pnpm", "check:sandbox"], certain: true, unheld: true };

function addUnheldGate(project: ProjectConfig): ProjectConfig {
  return ProjectConfigSchema.parse({
    ...project,
    setup: [{ name: "install", command: ["pnpm", "install"] }],
    gates: [UNHELD_GATE, ...project.gates],
    environment: { STORE_DIR: "/caches/store" },
  });
}

export const PROJECT_WITH_ENTRY_GATE = addUnheldGate(
  ProjectConfigSchema.parse({ ...PROJECT_CHECKED_ONCE_WHOLE, pullRequests: { repository: "acme/shop" } }),
);

export const READ_BY_A_REVIEWER: Policy = PolicySchema.parse({
  ...TEST_POLICY,
  review: { fromTier: "T0" },
  effectTries: { firstPauseSeconds: 0 },
});

const REFUSED: FakeGate = { kind: "refused", printed: "src/stream-1.ts:3: no sandbox held it" };

export const REFUSAL_AT_ENTRY = { gate: "sandbox", detail: "src/stream-1.ts:3: no sandbox held it" };

export function moveBranchTo({ world: { memory } }: TestApplication, commit: CommitId): void {
  memory.branchOf(stream).head = commit;
}

export function commitBesideBoros(app: TestApplication): CommitId {
  const { memory } = app.world;
  const { repository } = memory;
  const { head } = memory.branchOf(stream);
  const planted = repository.commit(
    new Map([...repository.filesOf(head), ["planted.txt", "not of boros\n"]]),
    head,
  );
  moveBranchTo(app, planted);
  return planted;
}

export type EntryBench = {
  readonly app: TestApplication;
  readonly checks: ChecksWithTrunkReadApart;
  readonly records: FakeRecords;
  readonly foldersOfUnheldGate: string[];
};

export function benchWithEntryGate(
  answers: readonly ("passes" | "refuses")[] = [],
  more: Parameters<typeof testApplication>[0] = {},
): EntryBench {
  const checks = new ChecksWithTrunkReadApart();
  const records = new FakeRecords();
  const app = testApplication({
    project: PROJECT_WITH_ENTRY_GATE,
    policy: READ_BY_A_REVIEWER,
    checks,
    records,
    ...more,
  });
  const { world } = app;
  const foldersOfUnheldGate: string[] = [];
  records.onOpen = () => world.log.push("record");
  checks.onChecks = () => {
    world.log.push("remote");
    return { kind: "passed" };
  };
  world.onGate = ({ name }, _seen, { workspace }) => {
    if (name !== "sandbox") return { kind: "passed" };
    world.log.push("unheld gate");
    foldersOfUnheldGate.push(workspace.path);
    return answers[foldersOfUnheldGate.length - 1] === "refuses" ? REFUSED : { kind: "passed" };
  };
  return { app, checks, records, foldersOfUnheldGate };
}
