import { THREAT_MODEL_PATH, threatModelProofFindings } from "./documents/threat-model-proofs.ts";
import type { Finding } from "./finding.ts";
import {
  LOCK_PATH,
  lockFindings,
  MANIFEST_NAME,
  manifestFindings,
  settingsFileFindings,
  WORKSPACE_PATH,
  workspaceFindings,
} from "./repository/dependencies.ts";
import { readWorkflow } from "./repository/workflow-shape.ts";
import { WORKFLOWS_FOLDER, workflowFindings } from "./repository/workflows.ts";
import { type RepositoryFiles, readTextOfRepositoryFile } from "./repository-files.ts";

const WORKFLOW_ENDING = /\.ya?ml$/;

function pathsOfWorkflows(repository: RepositoryFiles): string[] {
  return repository.paths.filter((path) => path.startsWith(WORKFLOWS_FOLDER) && WORKFLOW_ENDING.test(path));
}

function textIfThere(repository: RepositoryFiles, path: string): string | undefined {
  return repository.paths.includes(path) ? readTextOfRepositoryFile(repository, path) : undefined;
}

export function workflowFindingsOfRepository(repository: RepositoryFiles): Finding[] {
  return pathsOfWorkflows(repository).flatMap((path) =>
    workflowFindings({ path, text: readTextOfRepositoryFile(repository, path) }),
  );
}

export function dependencyFindingsOfRepository(repository: RepositoryFiles): Finding[] {
  return [
    ...repository.paths
      .filter((path) => path === MANIFEST_NAME || path.endsWith(`/${MANIFEST_NAME}`))
      .flatMap((path) => manifestFindings({ path, text: readTextOfRepositoryFile(repository, path) })),
    ...workspaceFindings(textIfThere(repository, WORKSPACE_PATH)),
    ...(repository.paths.includes(LOCK_PATH)
      ? lockFindings(readTextOfRepositoryFile(repository, LOCK_PATH))
      : []),
    ...settingsFileFindings(repository.paths),
  ];
}

function jobsOfEachWorkflow(repository: RepositoryFiles): Record<string, string[]> {
  return Object.fromEntries(
    pathsOfWorkflows(repository).map((path) => {
      const read = readWorkflow(readTextOfRepositoryFile(repository, path));
      const name = path.slice(WORKFLOWS_FOLDER.length).replace(WORKFLOW_ENDING, "");
      return [name, "workflow" in read ? Object.keys(read.workflow.jobs) : []];
    }),
  );
}

export function threatModelProofFindingsOfRepository(repository: RepositoryFiles): Finding[] {
  const threatModel = textIfThere(repository, THREAT_MODEL_PATH);
  if (threatModel === undefined) return [];
  return threatModelProofFindings(threatModel, {
    paths: repository.paths,
    jobsOfEachWorkflow: jobsOfEachWorkflow(repository),
  });
}
