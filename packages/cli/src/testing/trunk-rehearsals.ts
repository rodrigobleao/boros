import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Finding, type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { rehearseProjectsOnTheirTrunk } from "../commands/trunk-rehearsals.ts";
import { readFiles } from "../installation/doctor-files.ts";
import type { TestInstallation } from "./installation.ts";

export const NEVER_TOLD = new Promise<never>(() => {});

export const OPEN = { gates: "open" };

export const PASSED = {
  name: "rehearsal of the gates",
  project: "shop",
  status: "ok",
  seen: "The setup and the gates of the project passed on its trunk.",
};

export const READS_THE_REPOSITORY = {
  gates: [
    { name: "history", command: ["sh", "-c", 'test "$(git log -1 --format=%s)" = "Start the project"'] },
  ],
};

export function nodeCommand(name: string, script: string) {
  return { name, command: ["node", "-e", script, name] };
}

export function projectOfInstallationWith(installed: TestInstallation, more: object): ProjectConfig {
  return ProjectConfigSchema.parse({ ...installed.project, gates: [], ...more });
}

export function rehearseInInstallation(
  installed: TestInstallation,
  projects: readonly ProjectConfig[],
  isolation: object = OPEN,
  told: Promise<unknown> = NEVER_TOLD,
): Promise<Finding[]> {
  const policyFile = join(installed.folder, "policy.yaml");
  writeFileSync(policyFile, JSON.stringify({ isolation }));
  const projectFiles = projects.map((project) => {
    const file = join(installed.folder, `${project.id}.json`);
    writeFileSync(file, JSON.stringify(project));
    return file;
  });
  const { dataDir } = installed;
  const read = readFiles({ dataDir, projectFiles, policyFile });
  return rehearseProjectsOnTheirTrunk(dataDir, read.installed, told);
}
