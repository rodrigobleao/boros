import { join } from "node:path";
import type { Examinable } from "@boros/application";
import { ContainerCheckup } from "@boros/container-docker";
import { GitHubCheckup } from "@boros/issues-github";
import { NoticesCheckup } from "@boros/notices-webhook";
import { SandboxCheckup } from "@boros/sandbox-srt";
import { DatabaseCheckup } from "@boros/store-sqlite";
import { GitCheckup } from "@boros/workspace-git";
import { DATABASE_FILE } from "../constants.ts";
import { apiFrom } from "../installation/issues.ts";
import { type Machine, thisMachine } from "../service/service.ts";
import { BackupsCheckup } from "./doctor-backups.ts";
import { DiskCheckup } from "./doctor-disk.ts";
import { ListenCheckup } from "./doctor-listen.ts";
import { LocalPortsCheckup } from "./doctor-local-ports.ts";
import { DataFolderCheckup, LockCheckup, NodeCheckup, OwnFilesCheckup } from "./doctor-machine.ts";
import { OpenedFoldersCheckup } from "./doctor-opened-folders.ts";
import { RuntimesCheckup, sandboxedAmong } from "./doctor-runtimes.ts";
import { ServiceCheckup } from "./doctor-service.ts";
import { ServiceLogCheckup } from "./doctor-service-log.ts";
import { SettingsCheckup } from "./doctor-settings.ts";

export function partsOf(
  dataDir: string,
  listen: string,
  machine: Machine = thisMachine(),
  environment: Readonly<Record<string, string | undefined>> = process.env,
  serving = false,
): Examinable[] {
  return [
    new NodeCheckup(),
    new OwnFilesCheckup(),
    new GitCheckup(),
    new SettingsCheckup(),
    new DataFolderCheckup(dataDir),
    new DiskCheckup(dataDir),
    new DatabaseCheckup(join(dataDir, DATABASE_FILE)),
    new BackupsCheckup(dataDir),
    new LockCheckup(dataDir),
    new RuntimesCheckup(),
    new SandboxCheckup(sandboxedAmong()),
    new OpenedFoldersCheckup(dataDir, machine),
    new ContainerCheckup(),
    new GitHubCheckup({ api: apiFrom(environment), machine: environment }),
    new NoticesCheckup(environment),
    new ServiceCheckup(machine),
    new ServiceLogCheckup(machine),
    new ListenCheckup(listen, machine),
    new LocalPortsCheckup(serving, machine),
  ];
}
