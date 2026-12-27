import type { CodeMapRequest } from "../ports.ts";
import type { Files } from "./memory-repository.ts";

const CUT_NOTICE = "Cut to fit:";
const CUT_SHORTEST = "Cut.";

export function mapFilesOfFolder(
  files: Files | undefined,
  { project, workspace, maxChars }: CodeMapRequest,
): string {
  if (!files) throw new Error(`The workspace ${workspace.path} is not there.`);
  const whole = [`The project ${project.id} is one module.`, ...files.keys()].join("\n");
  if (whole.length <= maxChars) return whole;
  if (CUT_NOTICE.length <= maxChars) return `${CUT_NOTICE} ${whole}`.slice(0, maxChars);
  return CUT_SHORTEST.length <= maxChars ? CUT_SHORTEST : "";
}
