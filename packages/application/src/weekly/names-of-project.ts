import type { Application, StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";

export type NamesOfProject = {
  readonly project: readonly string[];
  readonly repository: readonly string[];
  readonly streams: readonly string[];
  readonly files: readonly string[];
  readonly people: readonly string[];
};

const ENDING_OF_REPOSITORY = /\.git\/*$/;
const FOLDER_OF_THIS_MACHINE = /^(?:\/|file:)/;
const NAME_AND_OWNER = 2;

function lastPartsOfAddress(address: string, howMany: number): string[] {
  return address
    .replace(ENDING_OF_REPOSITORY, "")
    .split(/[/:]/)
    .filter((part) => part !== "")
    .slice(-howMany);
}

function listNamesOfRepository(project: ProjectConfig): string[] {
  const { repository, remote, checks, issues, pullRequests } = project;
  const url = remote?.url ?? repository;
  const atForge = [checks, issues, pullRequests].flatMap((each) => each?.repository ?? []);
  return [
    ...lastPartsOfAddress(repository, 1),
    ...lastPartsOfAddress(url, FOLDER_OF_THIS_MACHINE.test(url) ? 1 : NAME_AND_OWNER),
    ...atForge.flatMap((name) => name.split("/")),
  ];
}

function listPeopleWhoAct(histories: readonly (readonly StoredEvent[])[]): string[] {
  return histories.flatMap((history) =>
    history.flatMap(({ meta }) => (meta.actor.kind === "person" ? [meta.actor.id] : [])),
  );
}

export async function gatherNamesOfProject(
  app: Pick<Application, "store" | "workspaces">,
  project: ProjectConfig,
  histories: readonly (readonly StoredEvent[])[],
): Promise<NamesOfProject> {
  return {
    project: [project.id, project.organization],
    repository: listNamesOfRepository(project),
    streams: await app.store.transaction((tx) => tx.streams()),
    files: (await app.workspaces.listFilesOfTrunk(project)).paths,
    people: [...new Set([...(project.issues?.authors ?? []), ...listPeopleWhoAct(histories)])],
  };
}
