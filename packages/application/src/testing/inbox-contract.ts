import { ActorIdSchema, CommandIdSchema, MAX_INTENT_CHARS, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { ProjectConfig } from "../project/project.ts";
import type { Inbox } from "../service/inbox.ts";

export type InboxUnderTest = {
  readonly inbox: Inbox;
  /** A project whose work is asked in the place that the inbox reads. */
  readonly project: ProjectConfig;
  /** A project that names no place to ask. */
  readonly elsewhere: ProjectConfig;
  /** Someone who may ask for work of the project asks for it there. */
  ask(title: string, body: string): void | Promise<void>;
  /** How many times that place was written that a request was taken. */
  written(): number | Promise<number>;
  lengthsToldTooLong(): readonly number[] | Promise<readonly number[]>;
};

/**
 * What every inbox owes the application, whatever stands behind it. An adapter calls this from its
 * own tests, with a place that needs no network.
 */
export function describeInbox(name: string, make: () => InboxUnderTest | Promise<InboxUnderTest>): void {
  describe(`${name}, as an inbox`, () => {
    it("has nothing waiting where nothing was asked, and for a project that names no place to ask", async () => {
      const { inbox, project, elsewhere, ask } = await make();
      expect(await inbox.waiting(project)).toEqual([]);
      await ask("Sell books", "A model for a book.");
      expect(await inbox.waiting(elsewhere)).toEqual([]);
    });

    it("gives what was asked as it was written, the oldest first, each with ids that the kernel takes", async () => {
      const { inbox, project, ask } = await make();
      await ask("Sell books", "A model for a book.");
      await ask("Sell maps", "");
      const waiting = await inbox.waiting(project);

      expect(waiting.map(({ title, body }) => ({ title, body }))).toEqual([
        { title: "Sell books", body: "A model for a book." },
        { title: "Sell maps", body: "" },
      ]);
      for (const request of waiting) {
        expect(StreamIdSchema.safeParse(request.stream).success).toBe(true);
        expect(CommandIdSchema.safeParse(request.command).success).toBe(true);
        expect(ActorIdSchema.safeParse(request.by).success).toBe(true);
      }
      expect(new Set(waiting.map((request) => request.stream)).size).toBe(2);
      expect(new Set(waiting.map((request) => request.command)).size).toBe(2);
      expect(waiting.map(({ number }) => number)).toEqual([1, 2]);
    });

    it("gives a request the same stream and the same command at every reading", async () => {
      const { inbox, project, ask } = await make();
      await ask("Sell books", "A model for a book.");
      const first = await inbox.waiting(project);
      await ask("Sell maps", "");
      const second = await inbox.waiting(project);
      expect(second[0]).toEqual(first[0]);
    });

    it("keeps listing a request after it was told that the request was taken", async () => {
      const { inbox, project, ask } = await make();
      await ask("Sell books", "A model for a book.");
      const [request] = await inbox.waiting(project);
      if (!request) throw new Error("The request does not wait.");
      await inbox.acknowledge(project, request);
      expect(await inbox.waiting(project)).toEqual([request]);
    });

    it("is written once that a request was taken, however many times it is asked to say so", async () => {
      const { inbox, project, ask, written } = await make();
      await ask("Sell books", "A model for a book.");
      await ask("Sell maps", "");
      const [books, maps] = await inbox.waiting(project);
      if (!books || !maps) throw new Error("The requests do not wait.");

      await inbox.acknowledge(project, books);
      await inbox.acknowledge(project, books);
      expect(await written()).toBe(1);
      await inbox.acknowledge(project, maps);
      await inbox.acknowledge(project, books);
      expect(await written()).toBe(2);
    });

    it("is written once that a request is too long and how long it is, also when its length changed since, and that says nothing of taking it", async () => {
      const { inbox, project, ask, written, lengthsToldTooLong } = await make();
      await ask("Sell books", "A model for a book.");
      await ask("Sell maps", "");
      const [books, maps] = await inbox.waiting(project);
      if (!books || !maps) throw new Error("The requests do not wait.");

      await inbox.tellTooLong(project, books, MAX_INTENT_CHARS + 1);
      await inbox.tellTooLong(project, books, MAX_INTENT_CHARS + 1);
      await inbox.tellTooLong(project, books, MAX_INTENT_CHARS + 2);
      expect(await lengthsToldTooLong()).toEqual([MAX_INTENT_CHARS + 1]);
      expect(await written()).toBe(0);
      await inbox.tellTooLong(project, maps, MAX_INTENT_CHARS + 3);
      expect(await lengthsToldTooLong()).toEqual([MAX_INTENT_CHARS + 1, MAX_INTENT_CHARS + 3]);
      await inbox.acknowledge(project, books);
      expect(await written()).toBe(1);
    });
  });
}
