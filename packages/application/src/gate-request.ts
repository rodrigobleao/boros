import type { Candidate } from "./candidate.ts";
import type { Application, GateRequest, WorkspaceRef } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import type { EffectRef } from "./run-contract.ts";

type RoundInWorkspace = { readonly ref: EffectRef; readonly workspace: WorkspaceRef };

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
  const gates = container ? project.gates : [...project.setup, ...project.gates];
  const inContainer = container
    ? { inContainer: { container, tree: await app.workspaces.export(project, ref.stream, commit) } }
    : {};
  return { ref, workspace, repository, gates, environment, patch, ...inContainer };
}
