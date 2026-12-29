import { type OpenTrouble, saidBy } from "@boros/application";
import { listLinesOfOpenTroubles } from "../reports/open-troubles-shown.ts";
import type { Machine } from "../service/service.ts";
import { installedServiceList } from "../service/service-installed.ts";
import { serviceFilesOf } from "../service/service-plist.ts";

export type ListTroublesKeptIn = (dataDir: string) => readonly OpenTrouble[];

export function sayTroublesOfInstalledService(
  machine: Machine,
  listTroublesKeptIn: ListTroublesKeptIn,
): void {
  const list = installedServiceList(machine);
  if (list === undefined) return;
  const { dataDir } = serviceFilesOf(list);
  try {
    for (const line of listLinesOfOpenTroubles(listTroublesKeptIn(dataDir))) machine.say(line);
  } catch (failure) {
    machine.complain(`boros: the open troubles in ${dataDir} could not be read. ${saidBy(failure)}`);
  }
}
