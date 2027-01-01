import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { recordMoveOfRuntime } from "@boros/application";
import { inspectJob, nodeJob, reapJob, startJob } from "@boros/jobs";
import { CommitIdSchema, InstantSchema } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import { RUNS_FOLDER } from "../constants.ts";
import {
  ASKED_BEFORE,
  ASKED_DURING_TRIAL,
  askFor,
  copyOf,
  databaseOf,
  givenUpOf,
  hasStoreGivenUp,
  ONE_CHANGE,
  openChangedStore,
  PREVIOUS_SERVES,
  PREVIOUS_VERSION,
  readStreamsAndClose,
  scriptThatChangesTables,
  TWO_CHANGES,
} from "../testing/changed-store.ts";
import { startAgainAsLaunchdUntil } from "../testing/launched-trial.ts";
import { openTrialBench, type StandIn, type TrialBench } from "../testing/trial-bench.ts";
import { changeOpenTrialOf } from "../updates/update-trial.ts";

vi.setConfig({ testTimeout: 120_000, maxConcurrency: 3 });

const LASTING_JOB = fileURLToPath(new URL("../testing/lasting-job.ts", import.meta.url));
const LIMITS = { proveWithinMinutes: 1, maxEndsBeforeProof: 0 };
const PREVIOUS_SERVES_ALL = `streams: ${ASKED_BEFORE}\n${PREVIOUS_SERVES}\n`;
const FAILS_ONCE_CHANGED = (changes: readonly string[]): StandIn => ({
  serve: `${scriptThatChangesTables(changes)}
  store.close();
  console.error("no such module");
  process.exitCode = 4;`,
});
const NEVER_ANSWERS_ONCE_CHANGED = (changes: readonly string[]): StandIn => ({
  serve: `
  const { existsSync } = await import("node:fs");
  const wasStarted = existsSync(flags[1] + "/started");
  writeFileSync(flags[1] + "/started", "yes");${scriptThatChangesTables(changes)}
  if (wasStarted) {
    process.once("SIGTERM", () => { store.close(); process.exit(0); });
    setTimeout(() => {}, 60_000);
  } else store.close();`,
});

async function withTrialOf(taken: StandIn, look: (bench: TrialBench) => Promise<void>): Promise<void> {
  const bench = await openTrialBench({ previous: PREVIOUS_VERSION, taken }, LIMITS);
  try {
    await askFor(ASKED_BEFORE, bench.openStore());
    await look(bench);
  } finally {
    bench.remove();
  }
}

const sentenceOfWayBack = ({ taken, left }: TrialBench) =>
  `boros: commit ${taken.slice(0, 10)} was taken and did not prove itself, and ${left.slice(0, 10)} runs again\n`;

async function expectPreviousVersionBack(bench: TrialBench, errors: string): Promise<void> {
  expect(errors.split(sentenceOfWayBack(bench))).toHaveLength(2);
  expect(bench.commits()).toEqual({ runtime: bench.left, previous: undefined, discarded: bench.taken });
  expect(bench.trial()).toBeUndefined();
  const refusals = (await bench.records()).filter(({ kind }) => kind === "updateRefused");
  expect(refusals).toMatchObject([{ stage: "trial", tried: bench.taken, running: bench.left }]);
}

describe.concurrent("the service, with a version that changed the tables and did not prove itself", () => {
  it.each([
    ["ends, after one change", FAILS_ONCE_CHANGED(ONE_CHANGE), 0],
    ["ends, after two changes", FAILS_ONCE_CHANGED(TWO_CHANGES), 0],
    ["never answers, after one change", NEVER_ANSWERS_ONCE_CHANGED(ONE_CHANGE), 1],
    ["never answers, after two changes", NEVER_ANSWERS_ONCE_CHANGED(TWO_CHANGES), 1],
  ])(
    "serves the previous one, which reads every stream, when the new one %s",
    (_how, taken, maxEndsBeforeProof) =>
      withTrialOf(taken, async (bench) => {
        const trial = { proveWithinMinutes: 1, maxEndsBeforeProof };
        changeOpenTrialOf(bench.taken, bench.dataDir, (open) => ({ ...open, limits: trial }));

        const starts = await startAgainAsLaunchdUntil(bench, PREVIOUS_SERVES, (startsBefore) => ({
          hurried: startsBefore === 1,
        }));

        expect(starts.ends).toHaveLength(maxEndsBeforeProof + 2);
        expect(starts.output).toBe(PREVIOUS_SERVES_ALL);
        expect(starts.errors).toContain(
          `The store of that version is kept at ${givenUpOf(bench)}, and the store that was put back lacks nothing`,
        );
        expect(hasStoreGivenUp(bench)).toBe(true);
        await expectPreviousVersionBack(bench, starts.errors);
      }),
  );

  it("tells what was recorded all the same, and keeps it with the refusal", () =>
    withTrialOf({ serve: "process.exitCode = 4;" }, async (bench) => {
      await askFor(ASKED_DURING_TRIAL, openChangedStore(bench));

      const starts = await startAgainAsLaunchdUntil(bench, PREVIOUS_SERVES);

      const lost = `- the request of the stream "${ASKED_DURING_TRIAL}"`;
      expect(starts.output).toBe(PREVIOUS_SERVES_ALL);
      expect(starts.errors).toContain(lost);
      await expectPreviousVersionBack(bench, starts.errors);
      expect((await bench.records()).at(-1)).toMatchObject({ said: expect.stringContaining(lost) });
    }));

  it("serves the new one again, and it works, when the store could not be put back", () =>
    withTrialOf({ serve: 'console.log("the new one serves");' }, async (bench) => {
      openChangedStore(bench).close();
      const reader = new DatabaseSync(databaseOf(bench));
      reader.exec("begin; select * from streams;");

      const starts = await startAgainAsLaunchdUntil(bench, "never said");

      reader.close();
      expect(starts.output).toBe("the new one serves\n".repeat(4));
      expect(starts.errors.split("could not be put back: ")).toHaveLength(2);
      expect(starts.errors).toContain("database is locked");
      expect(bench.commits()).toEqual({ runtime: bench.taken, previous: bench.left, discarded: undefined });
      expect(bench.trial()).toBeUndefined();
      expect(await readStreamsAndClose(openChangedStore(bench))).toEqual([ASKED_BEFORE]);
    }));
});

it("the service goes back with the store while a run under way goes on", () =>
  withTrialOf(FAILS_ONCE_CHANGED(ONE_CHANGE), async (bench) => {
    const run = join(bench.dataDir, RUNS_FOLDER, "stream-1", "run-1");
    try {
      await startJob(run, nodeJob(LASTING_JOB, [run]));

      const starts = await startAgainAsLaunchdUntil(bench, PREVIOUS_SERVES);

      await expectPreviousVersionBack(bench, starts.errors);
      expect(await inspectJob(run)).toMatchObject({ state: "running" });
    } finally {
      await reapJob(run);
    }
  }));

describe.concurrent("the service, with a copy that an earlier update left", () => {
  it.each([
    ["the same name", TWO_CHANGES],
    ["another name", ONE_CHANGE],
  ])("never puts it back, when it is under %s", (_name, changesOfEarlier) =>
    withTrialOf(FAILS_ONCE_CHANGED(TWO_CHANGES), async (bench) => {
      new SqliteStore(copyOf(bench, changesOfEarlier)).close();

      const starts = await startAgainAsLaunchdUntil(bench, PREVIOUS_SERVES);

      expect(starts.output).toBe(PREVIOUS_SERVES_ALL);
      await expectPreviousVersionBack(bench, starts.errors);
    }),
  );

  it("leaves the version on trial in its place when there is no other one", () =>
    withTrialOf({ serve: 'console.log("the new one serves");' }, async (bench) => {
      openChangedStore(bench).close();
      const earlier = `${databaseOf(bench)}.earlier`;
      const store = new SqliteStore(earlier);
      const [left, taken] = [CommitIdSchema.parse("e".repeat(40)), bench.left];
      await recordMoveOfRuntime({ store }, { left, taken, at: InstantSchema.parse(0) });
      store.close();
      copyFileSync(earlier, copyOf(bench));

      const starts = await startAgainAsLaunchdUntil(bench, "never said");

      expect(starts.output).toBe("the new one serves\n".repeat(4));
      expect(starts.errors).toContain(
        `could not be put back: The copy ${copyOf(bench)} was made by an earlier update, and not by this one.\n`,
      );
      expect(bench.commits()).toMatchObject({ runtime: bench.taken, previous: bench.left });
      expect(await readStreamsAndClose(openChangedStore(bench))).toEqual([ASKED_BEFORE]);
    }));
});

describe.concurrent("the service, on a disk with no room for the copy", () => {
  const CHANGES_TABLES_WITH_NO_ROOM: StandIn = {
    serve: `
  const { spawnSync } = await import("node:child_process");
  if (process.env["LIMITED"] === undefined) {
    const limited = 'ulimit -f 128; exec "$0" "$@"';
    const env = { ...process.env, LIMITED: "yes" };
    process.exitCode = spawnSync("sh", ["-c", limited, process.execPath, ...process.argv.slice(1)], { env, stdio: "inherit" }).status;
  } else {${scriptThatChangesTables(TWO_CHANGES)}
  }`,
  };

  it("goes back from a version that could not change the tables, with the store as it was", () =>
    withTrialOf(CHANGES_TABLES_WITH_NO_ROOM, async (bench) => {
      const starts = await startAgainAsLaunchdUntil(bench, PREVIOUS_SERVES);

      expect(starts.errors).toContain("The tables of the database were not changed");
      expect(starts.output).toBe(PREVIOUS_SERVES_ALL);
      expect(hasStoreGivenUp(bench)).toBe(false);
      await expectPreviousVersionBack(bench, starts.errors);
    }));
});
