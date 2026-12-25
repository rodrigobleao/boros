import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Clock, saidBy, troublesStillOpenAmong } from "@boros/application";
import { readTroublesWithoutChangingDatabase } from "@boros/store-sqlite";
import { DATABASE_FILE } from "./constants.ts";
import { loadSettings } from "./settings.ts";
import { describeOpenTroublesAsLines } from "./troubles.ts";

export type TroublesPlace = { readonly dataDir: string; readonly policyFile: string | undefined };

export type TroublesShown = { readonly lines: readonly string[]; readonly unread?: string };

const NONE: TroublesShown = { lines: [] };

export function readTroublesForServiceStatus(place: TroublesPlace, clock: Clock): TroublesShown {
  const dataDir = resolve(place.dataDir);
  const database = join(dataDir, DATABASE_FILE);
  if (!existsSync(database)) return NONE;
  try {
    const read = readTroublesWithoutChangingDatabase(database);
    if (read.kind === "older") return NONE;
    if (read.kind === "newer") {
      return {
        lines: [],
        unread: `the troubles kept in ${dataDir} are not read: its database is at version ${read.version}, which a newer boros made`,
      };
    }
    // why: the policy only says which troubles are still open, so with none kept one that does not parse is no problem; held by "says why it could not read the troubles under a policy that does not parse, and still ends well"
    if (read.troubles.length === 0) return NONE;
    const { policy } = loadSettings(dataDir, place.policyFile);
    return { lines: describeOpenTroublesAsLines(troublesStillOpenAmong(read.troubles, { clock, policy })) };
  } catch (failure) {
    return { lines: [], unread: `the troubles kept in ${dataDir} could not be read: ${saidBy(failure)}` };
  }
}
