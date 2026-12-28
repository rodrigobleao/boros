import { resolve } from "node:path";
import type { FilesNamed } from "./doctor-files.ts";

export type InstallationNamed = FilesNamed & { readonly listen: string };

export function flagsThatNameInstallation({
  dataDir,
  projectFiles,
  policyFile,
  listen,
}: InstallationNamed): string[] {
  return [
    "--data",
    resolve(dataDir),
    ...(policyFile === undefined ? [] : ["--policy", resolve(policyFile)]),
    ...projectFiles.flatMap((file) => ["--project", resolve(file)]),
    "--listen",
    listen,
  ];
}
