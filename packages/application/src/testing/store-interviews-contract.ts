import { InstantSchema, OrganizationIdSchema, ProjectIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Awaitable, WorkStore } from "../ports.ts";
import { answerOverEveryLimit } from "./interview-over-limits.ts";
import {
  COMMAND_AS_TYPED,
  interviewAcceptanceEntry,
  interviewAnswerEntry,
  interviewIn,
  interviewNamed,
  interviewRunEntry,
  keepInterviewEntries,
  runsOfInterviewsIn,
  SHOP_OF_INTERVIEWS,
} from "./kept-interviews.ts";
import { describeInterviewsCutShort } from "./store-interviews-cut-short-contract.ts";

const ORDERS = interviewNamed("orders");
const REFUNDS = interviewNamed("refunds");
const BLOG = { ...SHOP_OF_INTERVIEWS, project: ProjectIdSchema.parse("blog") };
const RIVAL = { ...SHOP_OF_INTERVIEWS, organization: OrganizationIdSchema.parse("rival") };
const LATER = InstantSchema.parse(90);
const CHARS_OF_LONG_COMMANDS = [40_000, 200_000];

const NOT_ACCEPTED = { kind: "none" };
const firstRun = interviewRunEntry("interview-orders-1");
const secondRun = interviewRunEntry("interview-orders-2", { costMicroUsd: 5 });
const answer = interviewAnswerEntry();
const acceptance = interviewAcceptanceEntry();

export function describeInterviews(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, as the home of what an interview leaves`, () => {
    it("says that nothing is kept under an id while nothing was, and lists no run", async () => {
      const store = await open();
      expect(await interviewIn(store)).toEqual({ kind: "none" });
      expect(await runsOfInterviewsIn(store)).toEqual([]);
      await store.close();
    });

    it("gives back an answer with every field filled, whole and not accepted, after a process starts again", async () => {
      const before = await open();
      const everyField = () =>
        interviewAnswerEntry({ goesOnFrom: { kind: "correction", answer: interviewNamed("orders-before") } });
      await keepInterviewEntries(before, everyField());
      const store = await again(before);
      const kept = { kind: "readable", answer: everyField(), acceptance: NOT_ACCEPTED, runs: [] };
      expect(await interviewIn(store)).toEqual(kept);
      expect(await interviewIn(store)).toEqual(kept);
      await store.close();
    });

    it("gives back an answer of no research that goes on from none, with neither filled in", async () => {
      const store = await open();
      const alone = interviewAnswerEntry({ research: { kind: "none" } });
      await keepInterviewEntries(store, alone);
      const kept = await interviewIn(store);
      expect(kept).toStrictEqual({ kind: "readable", answer: alone, acceptance: NOT_ACCEPTED, runs: [] });
      await store.close();
    });

    it.each(CHARS_OF_LONG_COMMANDS)(
      "keeps a command of %i characters as it was typed, its line breaks and the blank space at its ends included",
      async (chars) => {
        const before = await open();
        const commandAsTyped = `${COMMAND_AS_TYPED.padEnd(chars - 3, COMMAND_AS_TYPED)}\n  `;
        expect(commandAsTyped).toHaveLength(chars);
        await keepInterviewEntries(before, interviewAnswerEntry({ commandAsTyped }));
        const store = await again(before);
        expect(await interviewIn(store)).toMatchObject({ answer: { commandAsTyped } });
        await store.close();
      },
    );

    it("gives back an answer over each limit of today, with its blank texts and white space as they were", async () => {
      const store = await open();
      await keepInterviewEntries(store, answerOverEveryLimit());
      expect(await interviewIn(store)).toMatchObject({ kind: "readable", answer: answerOverEveryLimit() });
      await store.close();
    });

    it("keeps one answer of an id, the first, when it is kept twice and when another comes under its id", async () => {
      const store = await open();
      await keepInterviewEntries(store, answer, answer);
      await keepInterviewEntries(
        store,
        answer,
        interviewAnswerEntry({ commandAsTyped: "Sell maps.", keptAt: LATER }),
      );
      const kept = { kind: "readable", answer, acceptance: NOT_ACCEPTED, runs: [] };
      expect(await interviewIn(store)).toEqual(kept);
      await store.close();
    });

    it("keeps a correction and a next stage under ids of their own, and leaves the earlier answer as it was", async () => {
      const store = await open();
      await keepInterviewEntries(store, answer, acceptance);
      const correction = interviewAnswerEntry({
        interview: REFUNDS,
        goesOnFrom: { kind: "correction", answer: ORDERS },
      });
      const nextStage = interviewAnswerEntry({
        interview: interviewNamed("orders-2"),
        goesOnFrom: { kind: "next_stage", answer: ORDERS },
      });
      await keepInterviewEntries(store, correction, nextStage);
      for (const later of [correction, nextStage]) {
        expect(await interviewIn(store, later.interview)).toEqual({
          kind: "readable",
          answer: later,
          acceptance: NOT_ACCEPTED,
          runs: [],
        });
      }
      const earlier = { kind: "readable", answer, acceptance: { kind: "readable", acceptance }, runs: [] };
      expect(await interviewIn(store)).toEqual(earlier);
      await store.close();
    });

    it("keeps one acceptance beside its answer, the first and whole, and changes nothing of the answer", async () => {
      const before = await open();
      await keepInterviewEntries(before, answer);
      await keepInterviewEntries(before, acceptance);
      const store = await again(before);
      await keepInterviewEntries(
        store,
        acceptance,
        interviewAcceptanceEntry({ unitsDropped: [], keptAt: LATER }),
      );
      const accepted = { kind: "readable", acceptance: interviewAcceptanceEntry() };
      expect(await interviewIn(store)).toEqual({ kind: "readable", answer, acceptance: accepted, runs: [] });
      await store.close();
    });

    it("keeps the acceptance of each of two answers of a project, each beside its own answer", async () => {
      const before = await open();
      const answerOfRefunds = interviewAnswerEntry({ interview: REFUNDS });
      const acceptanceOfRefunds = interviewAcceptanceEntry({ interview: REFUNDS, unitsDropped: [] });
      await keepInterviewEntries(before, answer, answerOfRefunds, acceptance, acceptanceOfRefunds);
      const store = await again(before);
      expect(await interviewIn(store)).toEqual({
        kind: "readable",
        answer,
        acceptance: { kind: "readable", acceptance },
        runs: [],
      });
      expect(await interviewIn(store, REFUNDS)).toEqual({
        kind: "readable",
        answer: answerOfRefunds,
        acceptance: { kind: "readable", acceptance: acceptanceOfRefunds },
        runs: [],
      });
      await store.close();
    });

    it("keeps an acceptance that takes the answer as it is, under the policy", async () => {
      const store = await open();
      const asItIs = interviewAcceptanceEntry({
        improvementsTaken: [],
        wordsForPoints: [],
        unitsDropped: [],
        autonomy: { ofUnits: [] },
      });
      await keepInterviewEntries(store, answer, asItIs);
      expect(await interviewIn(store)).toMatchObject({
        acceptance: { kind: "readable", acceptance: asItIs },
      });
      await store.close();
    });

    it("records nothing of an acceptance whose answer is not kept, not even for an answer that comes later", async () => {
      const store = await open();
      await keepInterviewEntries(store, acceptance);
      expect(await interviewIn(store)).toEqual({ kind: "none" });
      const runNamedAsInterview = interviewRunEntry(ORDERS);
      const answerElsewhere = [{ interview: REFUNDS }, BLOG, RIVAL].map(interviewAnswerEntry);
      await keepInterviewEntries(store, runNamedAsInterview, ...answerElsewhere, acceptance);
      expect(await interviewIn(store)).toEqual({ kind: "unanswered", runs: [runNamedAsInterview] });
      await keepInterviewEntries(store, answer);
      expect(await interviewIn(store)).toMatchObject({ kind: "readable", acceptance: NOT_ACCEPTED });
      await store.close();
    });

    it("keeps the runs before an answer, after it and without one, in their order, each once under its name", async () => {
      const before = await open();
      const unanswered = interviewRunEntry("interview-refunds-1", { interview: REFUNDS });
      await keepInterviewEntries(before, firstRun);
      expect(await interviewIn(before)).toEqual({ kind: "unanswered", runs: [firstRun] });
      await keepInterviewEntries(before, answer, unanswered, secondRun);
      const store = await again(before);
      const sameName = { costMicroUsd: 9, keptAt: LATER };
      await keepInterviewEntries(store, firstRun, interviewRunEntry("interview-orders-1", sameName));
      await keepInterviewEntries(
        store,
        interviewRunEntry("interview-orders-2", { ...sameName, interview: REFUNDS }),
      );

      expect(await interviewIn(store)).toMatchObject({ kind: "readable", runs: [firstRun, secondRun] });
      expect(await interviewIn(store, REFUNDS)).toEqual({ kind: "unanswered", runs: [unanswered] });
      expect(await runsOfInterviewsIn(store)).toEqual([firstRun, unanswered, secondRun]);
      await store.close();
    });

    it("holds the same id in another project or organization for another interview", async () => {
      const store = await open();
      for (const [cost, origin] of [SHOP_OF_INTERVIEWS, BLOG, RIVAL].entries()) {
        await keepInterviewEntries(
          store,
          interviewRunEntry("interview-orders-1", { ...origin, costMicroUsd: cost }),
        );
      }
      await keepInterviewEntries(store, interviewAnswerEntry(BLOG), interviewAnswerEntry(RIVAL));
      await keepInterviewEntries(store, interviewAcceptanceEntry(RIVAL));

      const runOf = (cost: number, origin = SHOP_OF_INTERVIEWS) =>
        interviewRunEntry("interview-orders-1", { ...origin, costMicroUsd: cost });
      expect(await interviewIn(store)).toEqual({ kind: "unanswered", runs: [runOf(0)] });
      expect(await interviewIn(store, ORDERS, BLOG)).toEqual({
        kind: "readable",
        answer: interviewAnswerEntry(BLOG),
        acceptance: NOT_ACCEPTED,
        runs: [runOf(1, BLOG)],
      });
      expect(await interviewIn(store, ORDERS, RIVAL)).toEqual({
        kind: "readable",
        answer: interviewAnswerEntry(RIVAL),
        acceptance: { kind: "readable", acceptance: interviewAcceptanceEntry(RIVAL) },
        runs: [runOf(2, RIVAL)],
      });
      expect(await runsOfInterviewsIn(store)).toEqual([runOf(0)]);
      expect(await runsOfInterviewsIn(store, BLOG)).toEqual([runOf(1, BLOG)]);
      expect(await runsOfInterviewsIn(store, RIVAL)).toEqual([runOf(2, RIVAL)]);
      await store.close();
    });
  });

  describeInterviewsCutShort(name, open, again);
}
