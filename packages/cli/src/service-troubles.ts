import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Clock, openAmong, saidBy } from "@boros/application";
import { troublesKeptIn } from "@boros/store-sqlite";
import { DATABASE_FILE } from "./constants.ts";
import { loadSettings } from "./settings.ts";
import { troubleLines } from "./troubles.ts";

/** Where the troubles of a service are read: its data folder, and the policy file it was given, if any. */
export type TroublesPlace = { readonly dataDir: string; readonly policyFile: string | undefined };

/** What the status of the service says of the troubles: the lines to show, and why it could not read them, if so. */
export type TroublesShown = { readonly lines: readonly string[]; readonly unread?: string };

const NONE: TroublesShown = { lines: [] };

/**
 * The troubles that are open in the installation of the data folder, as `boros status` shows them,
 * at the instant of `clock` under the policy the service works under. Nothing when the folder holds
 * no installation, when the boros that wrote it keeps no troubles, or when nothing is open.
 *
 * It only reads. The database may be the one of a service that works now, of an older boros or of a
 * newer one, so it is never opened as the store opens it, which brings the tables up to date. A
 * database or a policy that cannot be read is said, and the status stands as it was.
 */
export function troublesShownIn(place: TroublesPlace, clock: Clock): TroublesShown {
  const dataDir = resolve(place.dataDir);
  const database = join(dataDir, DATABASE_FILE);
  if (!existsSync(database)) return NONE;
  try {
    const read = troublesKeptIn(database);
    if (read.kind === "older") return NONE;
    if (read.kind === "newer") {
      return {
        lines: [],
        unread: `the troubles kept in ${dataDir} are not read: its database is at version ${read.version}, which a newer boros made`,
      };
    }
    // The policy only says which of them are still open: with none kept, it is not read at all.
    if (read.troubles.length === 0) return NONE;
    const { policy } = loadSettings(dataDir, place.policyFile);
    return { lines: troubleLines(openAmong(read.troubles, { clock, policy })) };
  } catch (failure) {
    return { lines: [], unread: `the troubles kept in ${dataDir} could not be read: ${saidBy(failure)}` };
  }
}
