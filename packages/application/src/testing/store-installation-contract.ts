import { CommitIdSchema, InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type InstallationRecord, MAX_UPDATE_OUTPUT_CHARS } from "../installation/installation.ts";
import type { Awaitable, WorkStore } from "../ports.ts";

const OLD = CommitIdSchema.parse("a".repeat(40));
const NEW = CommitIdSchema.parse("b".repeat(40));
const NEWER = CommitIdSchema.parse("c".repeat(40));
const at = (ms: number) => InstantSchema.parse(ms);

const start: InstallationRecord = { kind: "started", version: "0.5.0", commit: OLD, at: at(5) };
const startOfUnknownCommit: InstallationRecord = { kind: "started", version: "0.5.0", at: at(6) };

function refusedUpdateTo(tried: typeof NEW, said = "no such package"): InstallationRecord {
  return { kind: "updateRefused", running: OLD, tried, stage: "install", said, at: at(7) };
}

const moveTo = (taken: typeof NEW): InstallationRecord => ({
  kind: "runtimeMoved",
  left: OLD,
  taken,
  at: at(8),
});

const stopAt = (ms: number): InstallationRecord => ({
  kind: "stoppedByHand",
  borosWasWorking: true,
  runsAndGatesEnded: 2,
  at: at(ms),
});
const stopOfWorkAlone: InstallationRecord = {
  kind: "stoppedByHand",
  borosWasWorking: false,
  runsAndGatesEnded: 1,
  at: at(10),
};
const serviceChange = (change: "installed" | "removed"): InstallationRecord => ({
  kind: "serviceChangedByHand",
  change,
  at: at(11),
});

const record = (store: WorkStore, ...records: InstallationRecord[]) =>
  store.transaction(async (tx) => {
    for (const each of records) await tx.recordInstallation(each);
  });
const recordsIn = (store: WorkStore) => store.transaction((tx) => tx.installationRecords());
const refusalIn = (store: WorkStore, tried: typeof NEW) =>
  store.transaction((tx) => tx.refusalOfUpdateTo(tried));

export function describeInstallationRecords(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, as the record of the boros that runs`, () => {
    it("has no record while nothing was recorded", async () => {
      const store = await open();
      expect(await recordsIn(store)).toEqual([]);
      await store.close();
    });

    it("gives the starts, the refused updates and the moves of the runtime in the order they were recorded, as they were given", async () => {
      const store = await open();
      await record(store, moveTo(NEWER), refusedUpdateTo(NEW), startOfUnknownCommit);
      await record(store, moveTo(NEW));
      await record(store, start);
      expect(await recordsIn(store)).toEqual([
        moveTo(NEWER),
        refusedUpdateTo(NEW),
        startOfUnknownCommit,
        moveTo(NEW),
        start,
      ]);
      await store.close();
    });

    it("keeps each start as a record of its own, also when two say the same", async () => {
      const store = await open();
      await record(store, start);
      await record(store, start);
      expect(await recordsIn(store)).toEqual([start, start]);
      await store.close();
    });

    it("keeps each move of the runtime as a record of its own, also when two say the same or its commit was refused", async () => {
      const store = await open();
      await record(store, moveTo(NEW), refusedUpdateTo(NEW));
      await record(store, moveTo(NEW));
      expect(await recordsIn(store)).toEqual([moveTo(NEW), refusedUpdateTo(NEW), moveTo(NEW)]);
      await store.close();
    });

    it("gives the stops and the changes of the service by hand in the order they were recorded, as they were given, also when two say the same", async () => {
      const store = await open();
      const acts = [
        serviceChange("removed"),
        stopAt(9),
        start,
        stopOfWorkAlone,
        serviceChange("installed"),
        stopAt(9),
        serviceChange("removed"),
      ];
      await record(store, ...acts);
      await record(store, serviceChange("installed"));
      expect(await recordsIn(store)).toEqual([...acts, serviceChange("installed")]);
      await store.close();
    });

    it("keeps one refusal of a commit that is recorded twice, the first, and does not fail", async () => {
      const store = await open();
      await record(store, refusedUpdateTo(NEW));
      await record(store, refusedUpdateTo(NEW, "asked again"), refusedUpdateTo(NEWER));
      await record(store, refusedUpdateTo(NEW));
      expect(await recordsIn(store)).toEqual([refusedUpdateTo(NEW), refusedUpdateTo(NEWER)]);
      await store.close();
    });

    it.each(["take", "install", "doctor", "rehearsal", "putBack", "trial"] as const)(
      "gives back a commit that was refused at the stage %s, as it was given",
      async (stage) => {
        const store = await open();
        const refused = {
          kind: "updateRefused",
          running: OLD,
          tried: NEW,
          stage,
          said: "",
          at: at(7),
        } as const;
        await record(store, refused);
        expect(await recordsIn(store)).toEqual([refused]);
        expect(await refusalIn(store, NEW)).toEqual({ kind: "readable", update: refused });
        await store.close();
      },
    );

    it("records nothing of a start whose transaction fails", async () => {
      const store = await open();
      const cut = new Error("The process died after the start was recorded.");
      const failing = store.transaction(async (tx) => {
        await tx.recordInstallation(start);
        throw cut;
      });
      await expect(failing).rejects.toThrow(cut);
      expect(await recordsIn(store)).toEqual([]);
      await store.close();
    });

    it("leaves out a record that cannot be read, and gives the ones after it", async () => {
      const store = await open();
      const fits = refusedUpdateTo(NEWER, "x".repeat(MAX_UPDATE_OUTPUT_CHARS));
      await record(
        store,
        start,
        refusedUpdateTo(NEW, "x".repeat(MAX_UPDATE_OUTPUT_CHARS + 1)),
        { kind: "started", version: "", at: at(8) },
        { kind: "stoppedByHand", borosWasWorking: false, runsAndGatesEnded: -1, at: at(8) },
        fits,
      );
      expect(await recordsIn(store)).toEqual([start, fits]);
      await store.close();
    });

    it("gives the refusal of a commit as it was first recorded, and says so when there is none or it cannot be read", async () => {
      const store = await open();
      expect(await refusalIn(store, NEW)).toEqual({ kind: "none" });
      const unreadable = refusedUpdateTo(NEWER, "x".repeat(MAX_UPDATE_OUTPUT_CHARS + 1));
      await record(store, start, refusedUpdateTo(NEW), unreadable, refusedUpdateTo(NEWER), moveTo(OLD));

      await record(store, refusedUpdateTo(NEW, "asked again"));
      expect(await refusalIn(store, NEW)).toEqual({ kind: "readable", update: refusedUpdateTo(NEW) });
      expect(await refusalIn(store, NEWER)).toEqual({ kind: "unreadable" });
      expect(await refusalIn(store, OLD)).toEqual({ kind: "none" });
      expect(await recordsIn(store)).toEqual([start, refusedUpdateTo(NEW), moveTo(OLD)]);
      await store.close();
    });

    it("finds the same records after a process starts again, and goes on from them", async () => {
      const before = await open();
      await record(before, start, refusedUpdateTo(NEW), moveTo(NEWER));

      const store = await again(before);
      await record(store, refusedUpdateTo(NEW), moveTo(NEWER), startOfUnknownCommit);
      expect(await recordsIn(store)).toEqual([
        start,
        refusedUpdateTo(NEW),
        moveTo(NEWER),
        moveTo(NEWER),
        startOfUnknownCommit,
      ]);
      await store.close();
    });
  });
}
