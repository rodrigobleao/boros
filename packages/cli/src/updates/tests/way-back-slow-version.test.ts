import { handClock } from "@boros/application/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ASKED_BEFORE,
  askFor,
  DOCTOR_OF_DATABASE,
  givenUpOf,
  hasStoreGivenUp,
  openChangedStore,
  PREVIOUS_VERSION,
  readStreamsAndClose,
  scriptThatChangesTables,
  TWO_CHANGES,
} from "../../testing/changed-store.ts";
import { FINDS_ALL_WELL, openTrialBench, type TrialBench } from "../../testing/trial-bench.ts";
import type { EndOfGoingBack } from "../put-back.ts";
import { RUNTIME_OF_THIS_BOROS } from "../self-updates.ts";
import { goBackFromTrial } from "../way-back-from-trial.ts";

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  ownStart: () => "now",
  startOf: async (pid: number) => (pid === process.pid ? "now" : undefined),
}));

let bench: TrialBench;
let timesEnded = 0;
afterEach(() => {
  timesEnded = 0;
  bench.remove();
});

function goBack(asItEnds: () => void): Promise<EndOfGoingBack> {
  const runtime = { ...RUNTIME_OF_THIS_BOROS, folder: bench.folder };
  const { given, openStore } = bench;
  const installation = { clock: handClock(), given, runtime, openStore };
  return goBackFromTrial(installation, bench, "It did not prove itself.", async () => {
    timesEnded += 1;
    asItEnds();
  });
}

describe("a version that changes the tables only once it was given up", () => {
  const changesTablesFirst = scriptThatChangesTables(TWO_CHANGES).replace("flags[1]", "flags[2]");

  async function openBenchOfSlowVersion(doctor?: string): Promise<void> {
    bench = await openTrialBench({ previous: { ...PREVIOUS_VERSION, doctor: doctor ?? FINDS_ALL_WELL } });
    await askFor(ASKED_BEFORE, bench.openStore());
  }

  it.each<[string, string | undefined, () => void]>([
    ["as it was told to end", undefined, () => openChangedStore(bench).close()],
    ["while the doctor looked", `${changesTablesFirst} store.close(); ${FINDS_ALL_WELL}`, () => {}],
    [
      "right before the doctor looked, which refuses them",
      `${changesTablesFirst} store.close(); ${DOCTOR_OF_DATABASE}`,
      () => {},
    ],
  ])(
    "goes back with the store too when the version changed the tables %s",
    async (_when, doctor, asItEnds) => {
      await openBenchOfSlowVersion(doctor);

      const end = await goBack(asItEnds);

      expect(end).toEqual({
        kind: "wentBack",
        ofStore: `The store of that version is kept at ${givenUpOf(bench)}, and the store that was put back lacks nothing that was asked, recorded or done in it.`,
      });
      expect(timesEnded).toBeGreaterThan(0);
      expect(bench.commits()).toEqual({ runtime: bench.left, previous: undefined, discarded: bench.taken });
      expect(await readStreamsAndClose(bench.openStore())).toEqual([ASKED_BEFORE]);
      const refusals = (await bench.records()).filter(({ kind }) => kind === "updateRefused");
      expect(refusals).toMatchObject([{ tried: bench.taken }]);
    },
  );

  it("ends the version, and leaves the store alone, when it changed no table", async () => {
    await openBenchOfSlowVersion();

    expect(await goBack(() => {})).toEqual({ kind: "wentBack" });

    expect(timesEnded).toBe(1);
    expect(hasStoreGivenUp(bench)).toBe(false);
    expect(await readStreamsAndClose(bench.openStore())).toEqual([ASKED_BEFORE]);
  });
});
