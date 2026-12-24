import { WORKFLOWS_FOLDER, workflowFindings } from "./checks/workflows.ts";
import type { Finding } from "./finding.ts";
import { type RepositoryFiles, readTextOfRepositoryFile } from "./repository-files.ts";

const WORKFLOW_ENDING = /\.ya?ml$/;

export function workflowFindingsOfRepository(repository: RepositoryFiles): Finding[] {
  return repository.paths
    .filter((path) => path.startsWith(WORKFLOWS_FOLDER) && WORKFLOW_ENDING.test(path))
    .flatMap((path) => workflowFindings({ path, text: readTextOfRepositoryFile(repository, path) }));
}
