import type { EffectRef } from "../agent/run-contract.ts";
import type { Application, GateRequest, WorkspaceRef } from "../ports.ts";
import type { GateSpec, ProjectConfig } from "../project/project.ts";
import type { Candidate } from "./candidate.ts";

type RoundInWorkspace = { readonly ref: EffectRef; readonly workspace: WorkspaceRef };

export function listHeldGates({ gates }: Pick<ProjectConfig, "gates">): GateSpec[] {
  return gates.flatMap(({ unheld, ...gate }) => (unheld ? [] : [gate]));
}

export function listUnheldGates({ gates }: Pick<ProjectConfig, "gates">): GateSpec[] {
  return gates.filter((gate) => gate.unheld);
}

export function requestSetupOfWorkspace(
  { repository, setup, environment }: ProjectConfig,
  { ref, workspace }: RoundInWorkspace,
): GateRequest {
  return { ref, workspace, repository, gates: setup, environment };
}

export async function requestGatesOnCandidate(
  app: Pick<Application, "workspaces">,
  project: ProjectConfig,
  { ref, workspace }: RoundInWorkspace,
  { commit, patch }: Candidate,
): Promise<GateRequest> {
  const { repository, environment, container } = project;
  const held = listHeldGates(project);
  const gates = container ? held : [...project.setup, ...held];
  const inContainer = container
    ? { inContainer: { container, tree: await app.workspaces.export(project, ref.stream, commit) } }
    : {};
  return { ref, workspace, repository, gates, environment, patch, ...inContainer };
}

export function requestUnheldGatesInCopy(
  project: ProjectConfig,
  { ref, workspace }: RoundInWorkspace,
): GateRequest {
  const { repository, environment, setup } = project;
  return { ref, workspace, repository, gates: [...setup, ...listUnheldGates(project)], environment };
}

export function refuseUnheldGateInContainer({ gates, inContainer }: GateRequest): void {
  const unheld = gates.find((gate) => gate.unheld);
  if (unheld && inContainer)
    throw new Error(
      `The gate ${unheld.name} is to run with nothing holding it, and its round runs in a container. No gate of the round was started.`,
    );
}
