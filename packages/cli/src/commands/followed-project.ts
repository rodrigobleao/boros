import { resolve } from "node:path";
import type { ProjectConfig } from "@boros/application";
import { flagsThatNameInstallation, type InstallationNamed } from "../installation/installation-flags.ts";
import {
  FOLLOWED_TRUNK_LOOK_EVERY_MS,
  RUNTIME_OF_THIS_BOROS,
  type TrunkFollowedWhileServing,
} from "../updates/self-updates.ts";

export function chooseFollowedProject(projects: readonly ProjectConfig[]): ProjectConfig | undefined {
  const following = projects.filter((project) => project.selfUpdate);
  if (following.length > 1) {
    const ids = following.map((project) => project.id).join(", ");
    throw new Error(
      `this boros can follow the trunk of one project, and more than one says selfUpdate: ${ids}`,
    );
  }
  return following[0];
}

type InstallationServed = InstallationNamed & { readonly accessFile: string };

function refuseInstallationInsideRuntime(
  { dataDir, accessFile, policyFile, projectFiles }: InstallationServed,
  projects: readonly ProjectConfig[],
): void {
  const { folder } = RUNTIME_OF_THIS_BOROS;
  const repositories = projects.map((project) => project.repository);
  const inside = [dataDir, accessFile, policyFile, ...projectFiles, ...repositories]
    .filter((path) => path !== undefined)
    .map((path) => resolve(path))
    .filter((path) => `${path}/`.startsWith(`${folder}/`));
  if (inside.length > 0) {
    throw new Error(
      `this boros cannot follow its own trunk, since each update replaces its folder, ${folder}, and what the installation keeps is there: ${inside.join(", ")}`,
    );
  }
}

export function chooseTrunkFollowedWhileServing(
  given: InstallationServed,
  projects: readonly ProjectConfig[],
): TrunkFollowedWhileServing | undefined {
  const project = chooseFollowedProject(projects);
  if (project === undefined) return undefined;
  refuseInstallationInsideRuntime(given, projects);
  const fileOfProject = given.projectFiles.filter((_file, place) => projects[place] === project);
  return {
    project,
    doctorFlags: flagsThatNameInstallation(given),
    rehearsalFlags: flagsThatNameInstallation({ ...given, projectFiles: fileOfProject }),
    runtime: RUNTIME_OF_THIS_BOROS,
    everyMs: FOLLOWED_TRUNK_LOOK_EVERY_MS,
  };
}
