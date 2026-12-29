import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type SubjectOfTrouble, subjectThatEnded, subjectThatMayWorkAgain } from "@boros/application";
import { InstantSchema, MS_PER_DAY, MS_PER_MINUTE } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DATABASE_FILE } from "../../constants.ts";
import { CLOCK, listTroublesKeptIn } from "../compose.ts";

const DISK = subjectThatMayWorkAgain("the disk");
const NOTICE = subjectThatEnded("the effect effect-1");

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-troubles-kept-"));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

async function keepTroubleOfAge(subject: SubjectOfTrouble, ageMs: number) {
  const wrong = { words: "It does not work.", since: InstantSchema.parse(CLOCK.now() - ageMs) };
  const store = new SqliteStore(join(dataDir, DATABASE_FILE));
  await store.transaction((tx) => tx.replaceOpenTroubles(subject, [wrong]));
  store.close();
  return { ...subject, ...wrong };
}

describe("the troubles that are kept in a data folder", () => {
  it("are none where nothing was started, and nothing is made there", () => {
    expect(listTroublesKeptIn(dataDir)).toEqual([]);
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it("are those that are open by the clock of the machine: one of a thing that ended is over after a day", async () => {
    const lasting = await keepTroubleOfAge(DISK, 2 * MS_PER_DAY);
    const lost = await keepTroubleOfAge(NOTICE, MS_PER_MINUTE);
    expect(listTroublesKeptIn(dataDir)).toEqual([lasting, lost]);
    await keepTroubleOfAge(NOTICE, MS_PER_DAY + MS_PER_MINUTE);
    expect(listTroublesKeptIn(dataDir)).toEqual([lasting]);
  });
});
