import { join } from "node:path";
import type { Examinable } from "@boros/application";
import { ContainerCheckup } from "@boros/container-docker";
import { GitHubCheckup } from "@boros/issues-github";
import { NoticesCheckup } from "@boros/notices-webhook";
import { SandboxCheckup } from "@boros/sandbox-srt";
import { DatabaseCheckup } from "@boros/store-sqlite";
import { GitCheckup } from "@boros/workspace-git";
import { DATABASE_FILE } from "./constants.ts";
import { BackupsCheckup } from "./doctor-backups.ts";
import { DiskCheckup } from "./doctor-disk.ts";
import { ListenCheckup } from "./doctor-listen.ts";
import { DataFolderCheckup, LockCheckup, NodeCheckup, OwnFilesCheckup } from "./doctor-machine.ts";
import { RuntimesCheckup, sandboxedAmong } from "./doctor-runtimes.ts";
import { ServiceCheckup } from "./doctor-service.ts";
import { apiFrom } from "./issues.ts";
import { type Machine, thisMachine } from "./service.ts";

/**
 * The parts of an installation that can look at themselves, in the order their findings are told:
 * what boros is run with, then where it keeps the work, then who does the work and what holds it,
 * then what a project asks of the outside, then the service and where boros listens. This is the
 * only place that knows which adapter looks at what, as `compose` is for the work. `listen` is the
 * address of the command line. Making the parts looks at nothing and opens nothing.
 */
export function partsOf(
  dataDir: string,
  listen: string,
  machine: Machine = thisMachine(),
  environment: Readonly<Record<string, string | undefined>> = process.env,
): Examinable[] {
  return [
    new NodeCheckup(),
    new OwnFilesCheckup(),
    new GitCheckup(),
    new DataFolderCheckup(dataDir),
    new DiskCheckup(dataDir),
    new DatabaseCheckup(join(dataDir, DATABASE_FILE)),
    new BackupsCheckup(dataDir),
    new LockCheckup(dataDir),
    new RuntimesCheckup(),
    new SandboxCheckup(sandboxedAmong()),
    new ContainerCheckup(),
    new GitHubCheckup({ api: apiFrom(environment), machine: environment }),
    new NoticesCheckup(environment),
    new ServiceCheckup(machine),
    new ListenCheckup(listen, machine),
  ];
}
