import { describe, expect, it } from "vitest";
import { type Notice, NoticeSchema } from "../notice.ts";
import type { Notifier } from "../ports.ts";
import type { ProjectConfig } from "../project.ts";

export type NotifierUnderTest = {
  readonly notifier: Notifier;
  /**
   * A project that wants its notices, in the document of boros and unsigned. Not as chat messages:
   * the webhook sends those without the id of the notice, a finding that its own tests name.
   */
  readonly project: ProjectConfig;
  /** A project that wants no notices. */
  readonly silent: ProjectConfig;
  /** The notices that the target of the project took, in order. */
  delivered(): readonly Notice[] | Promise<readonly Notice[]>;
  /** From now on the target is there and refuses every notice. */
  refuse(): void | Promise<void>;
  /** From now on the target cannot be reached at all. */
  away(): void | Promise<void>;
  /** From now on the target takes every notice again. */
  restore(): void | Promise<void>;
};

const merged: Notice = NoticeSchema.parse({
  id: "effect-1",
  organization: "acme",
  project: "shop",
  stream: "books",
  ending: "merged",
  intent: "Sell books.",
  commit: "a".repeat(40),
  sessions: 2,
  usage: {
    inputTokens: 10,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 5,
    costMicroUsd: 100,
    durationMs: 9,
    turns: 2,
  },
  at: 1_766_000_000_000,
});

const parked: Notice = NoticeSchema.parse({
  id: "effect-2",
  organization: "acme",
  project: "shop",
  stream: "maps",
  ending: "parked",
  reason: "attempts_exhausted",
  detail: "The tests failed three times.",
  sessions: 1,
  usage: {
    inputTokens: 3,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 1,
    costMicroUsd: 7,
    durationMs: 4,
    turns: 1,
  },
  at: 1_766_000_000_500,
});

/**
 * What every notifier owes the application, whatever stands behind it. An adapter calls this from its
 * own tests, with a target that needs no real service.
 */
export function describeNotifier(
  name: string,
  make: () => NotifierUnderTest | Promise<NotifierUnderTest>,
): void {
  describe(`${name}, as a notifier`, () => {
    it("delivers the notice of a merged stream and of a parked one as they were sent", async () => {
      const { notifier, project, delivered } = await make();
      await notifier.announce(project, merged);
      await notifier.announce(project, parked);

      const [first, second] = await delivered();
      expect(await delivered()).toHaveLength(2);
      expect(first).toEqual(merged);
      expect(first).toMatchObject({ id: "effect-1", ending: "merged", commit: merged.commit, at: merged.at });
      expect(first?.usage).toEqual(merged.usage);
      expect(second).toEqual(parked);
      expect(second).toMatchObject({ ending: "parked", reason: "attempts_exhausted", detail: parked.detail });
      expect(second).not.toHaveProperty("commit");
    });

    it("delivers a notice sent twice twice, with the same id, so that whoever receives it can tell", async () => {
      const { notifier, project, delivered } = await make();
      await notifier.announce(project, merged);
      await notifier.announce(project, merged);

      const got = await delivered();
      expect(got).toEqual([merged, merged]);
      expect(new Set(got.map((notice) => notice.id)).size).toBe(1);
    });

    it("fails when the target refuses, so that it is tried again, and delivers it once when it is", async () => {
      const { notifier, project, delivered, refuse, restore } = await make();
      await refuse();
      await expect(notifier.announce(project, merged)).rejects.toThrow();
      expect(await delivered()).toEqual([]);

      await restore();
      await notifier.announce(project, merged);
      expect(await delivered()).toEqual([merged]);
    });

    it("fails when the target cannot be reached", async () => {
      const { notifier, project, delivered, away } = await make();
      await away();
      await expect(notifier.announce(project, merged)).rejects.toThrow();
      expect(await delivered()).toEqual([]);
    });

    it("sends nothing for a project that wants no notices, even while the target is away or refuses", async () => {
      const { notifier, silent, delivered, refuse, away, restore } = await make();
      await notifier.announce(silent, merged);
      await refuse();
      await notifier.announce(silent, parked);
      await away();
      await notifier.announce(silent, merged);
      await restore();
      expect(await delivered()).toEqual([]);
    });
  });
}
