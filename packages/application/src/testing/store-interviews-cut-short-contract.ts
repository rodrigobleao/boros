import { CommandIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { START_OF_LOG } from "../log/cursor.ts";
import type { Awaitable, WorkStore } from "../ports.ts";
import type { InterviewEntry } from "../requests/interview-home.ts";
import {
  interviewAcceptanceEntry,
  interviewAnswerEntry,
  interviewIn,
  interviewRunEntry,
  keepInterviewEntries,
  runsOfInterviewsIn,
  SHOP_OF_INTERVIEWS,
} from "./kept-interviews.ts";

const CUT = new Error("The process died.");

const firstRun = interviewRunEntry("interview-orders-1");
const secondRun = interviewRunEntry("interview-orders-2", { costMicroUsd: 5 });
const answer = interviewAnswerEntry();
const acceptance = interviewAcceptanceEntry();

const WHOLE_SEQUENCE: readonly InterviewEntry[] = [firstRun, answer, secondRun, acceptance];
const HOME_OF_WHOLE_SEQUENCE = {
  kind: "readable",
  answer,
  acceptance: { kind: "readable", acceptance },
  runs: [firstRun, secondRun],
};

const MOMENTS_OF_DEATH = ["before", "after", "once its transaction ended after"] as const;
const DEATHS = WHOLE_SEQUENCE.flatMap((entry, index) =>
  MOMENTS_OF_DEATH.map((moment) => ({ moment, call: index + 1, kept: entry.kind, entry })),
);

async function keepUntilDeath(
  store: WorkStore,
  { moment, call, entry }: (typeof DEATHS)[number],
): Promise<void> {
  for (const earlier of WHOLE_SEQUENCE.slice(0, call - 1)) await keepInterviewEntries(store, earlier);
  if (moment === "once its transaction ended after") return keepInterviewEntries(store, entry);
  const dying = store.transaction(async (tx) => {
    if (moment === "after") await tx.keepInterviewEntry(entry);
    throw CUT;
  });
  await expect(dying).rejects.toThrow(CUT);
}

function spoilInstant<Entry extends InterviewEntry>(entry: Entry): Entry {
  return Object.assign({}, entry, { keptAt: "yesterday" });
}

export function describeInterviewsCutShort(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, as the home of an interview that was cut short, spoiled or read beside the log`, () => {
    it.each(DEATHS)(
      "ends as one that lived when the process dies $moment call $call, which keeps the $kept, and all is asked again",
      async (death) => {
        const before = await open();
        await keepUntilDeath(before, death);
        const store = await again(before);
        for (const entry of WHOLE_SEQUENCE) await keepInterviewEntries(store, entry);
        expect(await interviewIn(store)).toEqual(HOME_OF_WHOLE_SEQUENCE);
        expect(await runsOfInterviewsIn(store)).toEqual([firstRun, secondRun]);
        await store.close();
      },
    );

    it("keeps nothing of a transaction that fails halfway, which read what it had kept", async () => {
      const store = await open();
      const failing = store.transaction(async (tx) => {
        for (const entry of WHOLE_SEQUENCE) await tx.keepInterviewEntry(entry);
        expect(await tx.interviewOf(SHOP_OF_INTERVIEWS, answer.interview)).toEqual(HOME_OF_WHOLE_SEQUENCE);
        throw CUT;
      });
      await expect(failing).rejects.toThrow(CUT);
      expect(await interviewIn(store)).toEqual({ kind: "none" });
      expect(await runsOfInterviewsIn(store)).toEqual([]);
      await store.close();
    });

    it("tells an answer that cannot be read from one that is not kept, with its runs, and keeps no other in its place", async () => {
      const store = await open();
      await keepInterviewEntries(store, firstRun, spoilInstant(answer), acceptance);
      const unreadable = { kind: "unreadable", runs: [firstRun] };
      expect(await interviewIn(store)).toEqual(unreadable);
      await keepInterviewEntries(store, answer);
      expect(await interviewIn(store)).toEqual(unreadable);
      await store.close();
    });

    it("never says of an acceptance that cannot be read that the answer is not accepted, and keeps no second one", async () => {
      const store = await open();
      await keepInterviewEntries(store, answer, spoilInstant(acceptance));
      const accepted = { kind: "readable", answer, acceptance: { kind: "unreadable" }, runs: [] };
      expect(await interviewIn(store)).toEqual(accepted);
      await keepInterviewEntries(store, acceptance);
      expect(await interviewIn(store)).toEqual(accepted);
      await store.close();
    });

    it("leaves out a run that cannot be read and gives the others, and never says that nothing is kept", async () => {
      const store = await open();
      await keepInterviewEntries(store, spoilInstant(firstRun));
      expect(await interviewIn(store)).toEqual({ kind: "unanswered", runs: [] });
      expect(await runsOfInterviewsIn(store)).toEqual([]);
      await keepInterviewEntries(store, secondRun, firstRun);
      expect(await interviewIn(store)).toEqual({ kind: "unanswered", runs: [secondRun] });
      expect(await runsOfInterviewsIn(store)).toEqual([secondRun]);
      await store.close();
    });

    it("leaves no event, command, look, effect, trouble or open stream of an interview", async () => {
      const store = await open();
      await keepInterviewEntries(store, ...WHOLE_SEQUENCE);
      await store.transaction(async (tx) => {
        expect(await tx.lastCursor()).toBe(START_OF_LOG);
        expect(await tx.streams()).toEqual([]);
        expect(await tx.openStreams()).toEqual([]);
        expect(await tx.pendingEffects()).toEqual([]);
        expect(await tx.looksOf(SHOP_OF_INTERVIEWS)).toEqual([]);
        expect(await tx.openTroubles()).toEqual([]);
        for (const named of [answer.interview, firstRun.run, secondRun.run]) {
          expect(await tx.hasCommand(CommandIdSchema.parse(named))).toBe(false);
        }
      });
      await store.close();
    });
  });
}
