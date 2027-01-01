import type { RunRequest } from "../agent/run-contract.ts";
import type { GateRequest } from "../ports.ts";
import { type ProjectConfig, ProjectConfigSchema } from "../project/project.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "./checked-projects.ts";
import type { FakeWorld } from "./fakes.ts";

export const WRONG_CHANGES_AGAIN = {
  name: "mutation",
  command: ["pnpm", "mutation", "--again"],
  timeoutMs: 600_000,
};

export const TEST_OF_MEND = "src/other.test.ts";

export function nameWrongChangesIn(project: ProjectConfig): ProjectConfig {
  return ProjectConfigSchema.parse({
    ...project,
    checks: { ...project.checks, wrongChanges: WRONG_CHANGES_AGAIN },
  });
}

export const PROJECT_WITH_SHORT_MENDS = nameWrongChangesIn(PROJECT_CHECKED_ONCE_WHOLE);

export function isRoundOfWrongChanges({ ref }: Pick<GateRequest, "ref">): boolean {
  return ref.id.endsWith("-wrong-changes");
}

export function isToldOfShortMend({ purpose, brief }: RunRequest): boolean {
  return purpose === "implement" && brief.opening.startsWith("You are mending one refusal of a change");
}

export function leaveCodeAsRefused({ memory }: FakeWorld, { workspace }: RunRequest): void {
  const { stream, path } = workspace;
  const code = `src/${stream}.ts`;
  const refused = memory.repository.filesOf(memory.headOf(stream)).get(code);
  if (refused === undefined) throw new Error(`The refused commit of the stream ${stream} has no ${code}.`);
  memory.write(path, code, refused);
}

function addTestOfMend({ memory }: FakeWorld, { workspace }: RunRequest): void {
  memory.write(workspace.path, TEST_OF_MEND, "expects the round\n");
}

export type LeaveFiles = (world: FakeWorld, request: RunRequest) => void;

export const leaveTestsAlone: LeaveFiles = (world, request) => {
  leaveCodeAsRefused(world, request);
  addTestOfMend(world, request);
};

export function leaveFilesAfterRuns(
  world: FakeWorld,
  isMend: (request: RunRequest) => boolean,
  leaveFiles: LeaveFiles,
): void {
  const start = world.start.bind(world);
  world.start = async (request) => {
    const report = await start(request);
    if (isMend(request)) leaveFiles(world, request);
    return report;
  };
}

export function mendWithTestsAlone(world: FakeWorld): void {
  leaveFilesAfterRuns(world, isToldOfShortMend, leaveTestsAlone);
}
