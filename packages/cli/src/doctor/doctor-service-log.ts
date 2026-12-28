import { statSync } from "node:fs";
import type { Examinable, Finding } from "@boros/application";
import type { Machine } from "../service/service.ts";
import { installedServiceList } from "../service/service-installed.ts";
import { logFileOf } from "../service/service-plist.ts";

const BYTES_PER_MEGABYTE = 1_000_000;

// why: a log past a hundred megabytes is more than anyone reads, and far from filling a disk; held by "warns at a hundred megabytes, and not a byte before"
export const SERVICE_LOG_LIMIT_BYTES = 100 * BYTES_PER_MEGABYTE;

export type SizeOf = (file: string) => number | undefined;

const onTheDisk: SizeOf = (file) => statSync(file, { throwIfNoEntry: false })?.size;

const NO_SERVICE = "No service of boros is installed here, so no service log is written.";
const NAMES_NO_LOG = "The installed service names no log file in its property list.";
const NOT_THERE_YET = "The log that the installed service names is not there yet.";

const MAKE_ROOM =
  "Move the file aside or remove it, then start the service again, for instance with `boros service install` with the same options: launchd opens the file when it starts the service, so a file removed under a running service is only let go when the service starts again.";

function megabytesIn(bytes: number): number {
  return Math.floor(bytes / BYTES_PER_MEGABYTE);
}

export class ServiceLogCheckup implements Examinable {
  readonly about = "service log";
  private readonly machine: Machine;
  private readonly sizeOf: SizeOf;

  constructor(machine: Machine, sizeOf: SizeOf = onTheDisk) {
    this.machine = machine;
    this.sizeOf = sizeOf;
  }

  async examine(): Promise<Finding[]> {
    const name = this.about;
    const list = installedServiceList(this.machine);
    if (list === undefined) return [{ name, status: "absent", seen: NO_SERVICE }];
    const where = logFileOf(list);
    if (where === undefined) return [{ name, status: "absent", seen: NAMES_NO_LOG }];
    const bytes = this.sizeOf(where);
    if (bytes === undefined) return [{ name, where, status: "absent", seen: NOT_THERE_YET }];
    const limit = megabytesIn(SERVICE_LOG_LIMIT_BYTES);
    const size = `The service log holds ${megabytesIn(bytes)} MB`;
    if (bytes < SERVICE_LOG_LIMIT_BYTES) {
      return [{ name, where, status: "ok", seen: `${size}, under the limit of ${limit} MB.` }];
    }
    const seen = `${size}, at or past the limit of ${limit} MB, and boros never cuts this file.`;
    return [{ name, where, status: "warn", seen, advice: MAKE_ROOM }];
  }
}
