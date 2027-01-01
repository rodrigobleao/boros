import { existsSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handClock } from "@boros/application/testing";
import { SCHEMA_VERSION } from "@boros/store-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  copyOf,
  DOCTOR_OF_DATABASE,
  databaseOf,
  openChangedStore,
  PREVIOUS_VERSION,
  TWO_CHANGES,
} from "../../testing/changed-store.ts";
import { openTrialBench, type TrialBench } from "../../testing/trial-bench.ts";
import type { EndOfGoingBack } from "../put-back.ts";
import { RUNTIME_OF_THIS_BOROS } from "../self-updates.ts";
import { goBackFromTrial } from "../way-back-from-trial.ts";

const NEWER_VERSION = SCHEMA_VERSION + TWO_CHANGES.length;

let bench: TrialBench;
let timesEnded: number;
beforeEach(() => openBenchOfFailedVersion());
afterEach(() => bench.remove());

async function openBenchOfFailedVersion(doctor = DOCTOR_OF_DATABASE): Promise<void> {
  bench = await openTrialBench({ previous: { ...PREVIOUS_VERSION, doctor } });
  openChangedStore(bench).close();
  timesEnded = 0;
}

function goBack(): Promise<EndOfGoingBack> {
  const runtime = { ...RUNTIME_OF_THIS_BOROS, folder: bench.folder };
  const { given, openStore } = bench;
  const installation = { clock: handClock(), given, runtime, openStore };
  return goBackFromTrial(installation, bench, "It did not prove itself.", async () => {
    timesEnded += 1;
  });
}

const shortOf = (commit: string) => commit.slice(0, 10);

describe("nothing moves, and the version on trial is not ended", () => {
  const seenByDoctor = (finding: object) =>
    `console.log(JSON.stringify({ findings: [${JSON.stringify(finding)}] })); process.exitCode = 1;`;
  const doctorRefused = (found: string) =>
    `the doctor of the previous version, commit ${shortOf(bench.left)} in ${bench.previous}, did not say that it can work here:\n${found}`;

  async function makeCopyOneOfEarlierUpdate(): Promise<void> {
    const copy = new DatabaseSync(copyOf(bench));
    copy.exec("delete from installation_records where kind = 'runtimeMoved'");
    copy.close();
  }

  it.each<[string, () => Promise<void> | void, () => string]>([
    [
      "the previous version is missing",
      () => renameSync(bench.previous, `${bench.previous}.away`),
      () =>
        `the last recorded move kept commit ${shortOf(bench.left)} in ${bench.previous}, where there is no commit that git can read now`,
    ],
    [
      "there is no copy",
      () => rmSync(copyOf(bench)),
      () => `There is no copy of the database from before version ${NEWER_VERSION}, at ${copyOf(bench)}.`,
    ],
    [
      "the copy is the one of an earlier update, under the same name",
      makeCopyOneOfEarlierUpdate,
      () => `The copy ${copyOf(bench)} was made by an earlier update, and not by this one.`,
    ],
    [
      "the copy is damaged",
      () => writeFileSync(copyOf(bench), "no database at all, and long enough to be read as the head of one"),
      () => `The copy ${copyOf(bench)} does not open as a database: file is not a database`,
    ],
    [
      "the database does not open",
      () => writeFileSync(databaseOf(bench), "no database at all, and long enough to be read as a head"),
      () =>
        `Which copy belongs to the database ${databaseOf(bench)} is not known, since it does not open as one: file is not a database`,
    ],
    [
      "the doctor of the previous version finds something else wrong too",
      async () => {
        bench.remove();
        const other = `findings.push({ name: "disk", status: "wrong", seen: "It is full." });`;
        await openBenchOfFailedVersion(DOCTOR_OF_DATABASE.replace("console.log", `${other}\n  console.log`));
      },
      () =>
        doctorRefused(
          `  database: The database is at version ${NEWER_VERSION}, and this boros knows version ${SCHEMA_VERSION}: a newer boros made it, and this one refuses to open it.\n  disk: It is full.`,
        ),
    ],
    [
      "that doctor finds another fault of the database",
      async () => {
        bench.remove();
        const fault = { name: "database", status: "wrong", seen: "It is not whole." };
        await openBenchOfFailedVersion(seenByDoctor(fault));
      },
      () => doctorRefused("  database: It is not whole."),
    ],
    [
      "that doctor ends with no answer",
      async () => {
        bench.remove();
        await openBenchOfFailedVersion('console.log("no such module"); process.exitCode = 1;');
      },
      () => doctorRefused(`  no such module\n  ${process.execPath} ended with 1.`),
    ],
    [
      "that doctor fails and finds nothing wrong",
      async () => {
        bench.remove();
        await openBenchOfFailedVersion(seenByDoctor({ name: "disk", status: "ok", seen: "Fine." }));
      },
      () =>
        doctorRefused(
          `  {"findings":[{"name":"disk","status":"ok","seen":"Fine."}]}\n  ${process.execPath} ended with 1.`,
        ),
    ],
  ])("when %s", async (_what, spoil, why) => {
    await spoil();
    writeFileSync(bench.discarded, "an older version");
    const before = { commits: bench.commits(), names: readdirSync(bench.dataDir) };

    const end = await goBack();

    expect(end).toEqual({ kind: "nothingMoved", why: why() });
    expect(timesEnded).toBe(0);
    expect({ commits: bench.commits(), names: readdirSync(bench.dataDir) }).toEqual(before);
    expect(existsSync(bench.discarded)).toBe(true);
  });
});
