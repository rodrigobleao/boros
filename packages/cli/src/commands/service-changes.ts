import { statSync } from "node:fs";
import { join } from "node:path";
import { type ServiceChangeByHand, saidBy } from "@boros/application";
import { DATABASE_FILE, EXIT_OK } from "../constants.ts";
import type { Machine } from "../service/service.ts";
import { installedServiceList } from "../service/service-installed.ts";
import { serviceFilesOf } from "../service/service-plist.ts";
import { recordActByHandIn } from "./acts-by-hand.ts";
import type { HandedToCommand } from "./command-table.ts";

type ChangeOfService = ServiceChangeByHand["change"];

type PlaceOfRecord =
  { readonly kind: "database"; readonly dataDir: string } | { readonly kind: "unread"; readonly why: string };

const CHANGE_THAT_EACH_ACTION_MAKES: ReadonlyMap<string | undefined, ChangeOfService> = new Map([
  ["install", "installed"],
  ["remove", "removed"],
]);

export function readChangeOfService(action: string | undefined): ChangeOfService | undefined {
  return CHANGE_THAT_EACH_ACTION_MAKES.get(action);
}

function findDataFolderOfInstalledService(machine: Machine): string | undefined {
  const list = installedServiceList(machine);
  return list === undefined ? undefined : serviceFilesOf(list).dataDir;
}

function findWhereChangeIsRecorded(
  change: ChangeOfService,
  dataDirGiven: string,
  machine: Machine,
): PlaceOfRecord | undefined {
  try {
    const dataDir = change === "installed" ? dataDirGiven : findDataFolderOfInstalledService(machine);
    if (dataDir === undefined) return undefined;
    const database = statSync(join(dataDir, DATABASE_FILE), { throwIfNoEntry: false });
    return database === undefined ? undefined : { kind: "database", dataDir };
  } catch (failure) {
    return { kind: "unread", why: saidBy(failure) };
  }
}

export async function changeServiceAndRecordIt(
  change: ChangeOfService,
  { asked, parts, complain }: HandedToCommand,
  machine: Machine,
): Promise<number> {
  // why: a removal deletes the file that names the data folder, and a service that was just loaded may make the database of a first install; held by "records nothing of a first install, also when the service makes the database as soon as it is loaded"
  const place = findWhereChangeIsRecorded(change, asked.dataDir, machine);
  const code = parts.service(asked.argument, asked, machine);
  if (code !== EXIT_OK) return code;
  if (place?.kind === "unread") {
    complain(
      `what this command did was not recorded, since the data folder of the service could not be looked at: ${place.why}`,
    );
  }
  if (place?.kind === "database") {
    const act = { kind: "serviceChangedByHand", change, at: parts.clock.now() } as const;
    await recordActByHandIn(place.dataDir, act, { parts, complain });
  }
  return code;
}
