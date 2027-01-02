import { CommitIdSchema, InstantSchema, MS_PER_DAY } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../../project/project.ts";
import { summaryOf, WorkSummarySchema } from "../../reports/summary.ts";
import { summaryOver } from "../../service/front.ts";
import { handClock } from "../../testing/clocks.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import {
  holdsPartOfPrintedKey,
  MARK_OF_PRINTED_KEY,
  TEXT_WITH_KEY,
  TEXT_WITH_MARK,
  writeTextsWithKeyAtCut,
} from "../../testing/printed-keys.ts";
import { recordActByHand } from "../acts-by-hand.ts";
import {
  type InstallationRecord,
  MAX_UPDATE_OUTPUT_CHARS,
  type PrintedByUpdate,
  recordMoveOfRuntime,
  recordRefusedUpdate,
  recordStartOfBoros,
} from "../installation.ts";

const OLD = CommitIdSchema.parse("a".repeat(40));
const NEW = CommitIdSchema.parse("b".repeat(40));
const at = (ms: number) => InstantSchema.parse(ms);
const SINCE = at(5_000);
const UNTIL = at(9_000);

const startAt = (ms: number, version = "0.5.0"): InstallationRecord => ({
  kind: "started",
  version,
  commit: OLD,
  at: at(ms),
});
const refusalAt = (ms: number): InstallationRecord => ({
  kind: "updateRefused",
  running: OLD,
  tried: NEW,
  stage: "doctor",
  said: "git is missing",
  at: at(ms),
});
const moveAt = (ms: number): InstallationRecord => ({
  kind: "runtimeMoved",
  left: OLD,
  taken: NEW,
  at: at(ms),
});

const ACTS_BY_HAND = [
  { kind: "stoppedByHand", borosWasWorking: true, runsAndGatesEnded: 2, at: at(6_000) },
  { kind: "serviceChangedByHand", change: "removed", at: at(7_000) },
  { kind: "serviceChangedByHand", change: "installed", at: at(8_000) },
] as const;

const installationIn = (...records: InstallationRecord[]) =>
  summaryOf([], SINCE, UNTIL, [], records).installation;

async function saidOfUpdateThatPrinted(
  printed: string,
  kept: PrintedByUpdate["kept"] = "end",
): Promise<string> {
  const { store } = testApplication({});
  const refused = { running: OLD, tried: NEW, stage: "rehearsal", printed, kept, at: at(1) } as const;
  await recordRefusedUpdate({ store }, refused);
  const [record] = await store.transaction((tx) => tx.installationRecords());
  if (record?.kind !== "updateRefused") throw new Error("The refused update was not recorded.");
  return record.said;
}

describe("the boros that runs, in the summary of a window", () => {
  it("lists the starts and the refused updates inside the window, both ends included, in time order", () => {
    const records = [
      startAt(4_999),
      refusalAt(4_999),
      startAt(9_000),
      startAt(5_000),
      refusalAt(9_000),
      refusalAt(5_000),
      startAt(9_001),
      refusalAt(9_001),
    ];
    expect(installationIn(...records)).toEqual({
      running: startAt(5_000),
      starts: [startAt(5_000), startAt(9_000)],
      refusedUpdates: [refusalAt(5_000), refusalAt(9_000)],
    });
  });

  it("says which boros runs when its last start was before the window, and never one that started after it", () => {
    const records = [startAt(1_000, "0.4.8"), startAt(2_000), refusalAt(3_000), startAt(9_001, "0.5.1")];
    expect(installationIn(...records)).toEqual({
      running: startAt(2_000),
      starts: [],
      refusedUpdates: [],
    });
  });

  it("says nothing of a move of the runtime, which the start after it shows", () => {
    expect(installationIn(startAt(5_000), moveAt(6_000), refusalAt(7_000))).toStrictEqual({
      running: startAt(5_000),
      starts: [startAt(5_000)],
      refusedUpdates: [refusalAt(7_000)],
    });
    expect(installationIn(moveAt(6_000))).toStrictEqual({ starts: [], refusedUpdates: [] });
  });

  it("says nothing of a stop or of a change of the service by hand", () => {
    expect(installationIn(startAt(5_000), ...ACTS_BY_HAND)).toStrictEqual({
      running: startAt(5_000),
      starts: [startAt(5_000)],
      refusedUpdates: [],
    });
  });

  it("names no boros when none had started by the end of the window", () => {
    expect(installationIn(startAt(9_001))).toStrictEqual({ starts: [], refusedUpdates: [] });
    expect(summaryOf([], SINCE, UNTIL).installation).toStrictEqual({ starts: [], refusedUpdates: [] });
  });

  it("is empty in a summary written before the starts were recorded, and read back whole in one of today", () => {
    const summary = summaryOf([], SINCE, UNTIL, [], [startAt(5_000), refusalAt(6_000)]);
    expect(WorkSummarySchema.parse(JSON.parse(JSON.stringify(summary)))).toEqual(summary);
    const { installation: _, ...older } = summary;
    expect(WorkSummarySchema.parse(older).installation).toEqual({ starts: [], refusedUpdates: [] });
  });

  it("is the same for every project and organization, from what the store keeps", async () => {
    const clock = handClock(5 * MS_PER_DAY);
    const app = testApplication({ clock });
    const early = { version: "0.5.0", commit: OLD, at: at(1) };
    const late = { version: "0.5.1", commit: undefined, at: clock.now() };
    await recordStartOfBoros(app, early);
    await recordStartOfBoros(app, late);
    await recordRefusedUpdate(app, {
      running: OLD,
      tried: NEW,
      stage: "install",
      printed: "no such package\n",
      kept: "end",
      at: clock.now(),
    });

    const elsewhere = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog", organization: "other" });
    for (const project of [TEST_PROJECT, elsewhere]) {
      expect((await summaryOver(app, project, 1)).installation).toEqual({
        running: { kind: "started", ...late },
        starts: [{ kind: "started", ...late }],
        refusedUpdates: [
          {
            kind: "updateRefused",
            running: OLD,
            tried: NEW,
            stage: "install",
            said: "no such package",
            at: clock.now(),
          },
        ],
      });
    }
  });
});

describe("a move of the runtime to a new commit", () => {
  it("is recorded with the commit that was left, the one that was taken and the instant, each time", async () => {
    const { store } = testApplication({});
    await recordMoveOfRuntime({ store }, { left: OLD, taken: NEW, at: at(6_000) });
    await recordMoveOfRuntime({ store }, { left: OLD, taken: NEW, at: at(6_000) });
    expect(await store.transaction((tx) => tx.installationRecords())).toEqual([moveAt(6_000), moveAt(6_000)]);
  });
});

describe("an act by hand on the installation", () => {
  it("is recorded as it was given, each time", async () => {
    const { store } = testApplication({});
    for (const act of ACTS_BY_HAND) await recordActByHand({ store }, act);
    await recordActByHand({ store }, ACTS_BY_HAND[0]);
    const records = await store.transaction((tx) => tx.installationRecords());
    expect(records).toEqual([...ACTS_BY_HAND, ACTS_BY_HAND[0]]);
  });
});

describe("what the failing command of an update said", () => {
  it("is kept whole up to the limit, without the blank lines around it", async () => {
    const fits = `first\n${"x".repeat(MAX_UPDATE_OUTPUT_CHARS - 6)}`;
    expect(fits).toHaveLength(MAX_UPDATE_OUTPUT_CHARS);
    expect(await saidOfUpdateThatPrinted(`\n${fits}\n\n`)).toBe(fits);
    expect(await saidOfUpdateThatPrinted(" \n")).toBe("");
  });

  it("is kept as the last whole lines that fit when it is longer", async () => {
    const last = "y".repeat(MAX_UPDATE_OUTPUT_CHARS - 4);
    expect(await saidOfUpdateThatPrinted(`first\nabcd\nend\n${last}`)).toBe(`end\n${last}`);
    expect(await saidOfUpdateThatPrinted(`first\nabcdef\n${last}`)).toBe(last);
  });

  it("is kept as the end of its last line when that line alone is longer", async () => {
    const end = `${"z".repeat(MAX_UPDATE_OUTPUT_CHARS - 5)}ended`;
    expect(await saidOfUpdateThatPrinted(`first\ncut${end}`)).toBe(end);
  });

  it("is kept from its start, cut at the limit, when that is the part that is asked for", async () => {
    const fits = `The gate failed.\n${"x".repeat(MAX_UPDATE_OUTPUT_CHARS - 17)}`;
    expect(fits).toHaveLength(MAX_UPDATE_OUTPUT_CHARS);
    expect(await saidOfUpdateThatPrinted(`\n${fits}\n`, "start")).toBe(fits);
    expect(await saidOfUpdateThatPrinted(`\n${fits}cut\nlast\n`, "start")).toBe(fits);
  });

  it.each(["start", "end"] as const)("holds no part of a key when its %s is kept", async (kept) => {
    expect(await saidOfUpdateThatPrinted(TEXT_WITH_KEY, kept)).toBe(TEXT_WITH_MARK);
    for (const printed of writeTextsWithKeyAtCut(MAX_UPDATE_OUTPUT_CHARS)) {
      const said = await saidOfUpdateThatPrinted(printed, kept);
      expect(said).toContain(MARK_OF_PRINTED_KEY);
      expect(holdsPartOfPrintedKey(said)).toBe(false);
    }
  });
});
