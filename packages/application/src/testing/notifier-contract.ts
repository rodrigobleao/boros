import { describe, expect, it } from "vitest";
import type { Notifier } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { QueueStopNotice } from "../queue/queue-stop-notice.ts";
import type { Notice } from "../reports/notice.ts";

export type Delivery =
  | { readonly id: string; readonly ending: Notice["ending"] }
  | { readonly id: string; readonly kind: QueueStopNotice["kind"] };

export type NotifierUnderTest = {
  readonly notifier: Notifier;
  /** A project that wants its notices, at a target that the suite can read back. */
  readonly project: ProjectConfig;
  /** A project that wants no notices. */
  readonly silent: ProjectConfig;
  /**
   * The notices that the suite sends to the project: one of a merged stream and one of a parked
   * stream, with different ids. They are meant for the project, so a target that tells only some
   * streams gives notices of streams that it would tell.
   */
  readonly notices: { readonly merged: Notice; readonly parked: Notice };
  readonly queueStop: { readonly notice: QueueStopNotice; readonly isTold: boolean };
  /** The deliveries that the target of the project took, in order, read from what the target keeps. */
  delivered(): readonly Delivery[] | Promise<readonly Delivery[]>;
  /** From now on the target is there and refuses every notice. */
  refuse(): void | Promise<void>;
  /** From now on the target cannot be reached at all. */
  away(): void | Promise<void>;
  /** From now on the target takes every notice again. */
  restore(): void | Promise<void>;
};

/** The target under test, once the suite has checked that the notices it was given can be told apart. */
async function made(make: () => NotifierUnderTest | Promise<NotifierUnderTest>): Promise<NotifierUnderTest> {
  const under = await make();
  const { merged, parked } = under.notices;
  expect(merged.ending).toBe("merged");
  expect(parked.ending).toBe("parked");
  expect(merged.id).not.toBe(parked.id);
  return under;
}

const deliveryOf = (notice: Notice | QueueStopNotice): Delivery =>
  "kind" in notice ? { id: notice.id, kind: notice.kind } : { id: notice.id, ending: notice.ending };

const isTaken = (announced: Promise<void>): Promise<boolean> =>
  announced.then(
    () => true,
    () => false,
  );

/**
 * What every notifier owes the application, whatever stands behind it: the promise of the port and
 * nothing more. What one kind of target owes besides, such as the whole notice in a body, is held by
 * the tests of its adapter. An adapter calls this from its own tests, with a target that needs no
 * real service.
 */
export function describeNotifier(
  name: string,
  make: () => NotifierUnderTest | Promise<NotifierUnderTest>,
): void {
  describe(`${name}, as a notifier`, () => {
    it("delivers the notice of a merged stream and of a parked one, each with its id and its ending", async () => {
      const { notifier, project, notices, delivered } = await made(make);
      await notifier.announce(project, notices.merged);
      await notifier.announce(project, notices.parked);

      expect(await delivered()).toEqual([deliveryOf(notices.merged), deliveryOf(notices.parked)]);
    });

    it("may deliver a notice sent twice more than once, always with its id, so that whoever receives it can tell", async () => {
      const { notifier, project, notices, delivered } = await made(make);
      await notifier.announce(project, notices.merged);
      await notifier.announce(project, notices.merged);

      const got = await delivered();
      expect(got.length).toBeGreaterThan(0);
      for (const delivery of got) expect(delivery).toEqual(deliveryOf(notices.merged));
    });

    it("fails when the target refuses, so that it is tried again, and delivers it once when it is", async () => {
      const { notifier, project, notices, delivered, refuse, restore } = await made(make);
      await refuse();
      await expect(notifier.announce(project, notices.merged)).rejects.toThrow();
      expect(await delivered()).toEqual([]);

      await restore();
      await notifier.announce(project, notices.merged);
      expect(await delivered()).toEqual([deliveryOf(notices.merged)]);
    });

    it("fails when the target cannot be reached", async () => {
      const { notifier, project, notices, delivered, away } = await made(make);
      await away();
      await expect(notifier.announce(project, notices.merged)).rejects.toThrow();
      expect(await delivered()).toEqual([]);
    });

    it("sends nothing for a project that wants no notices, even while the target is away or refuses", async () => {
      const { notifier, silent, notices, delivered, refuse, away, restore } = await made(make);
      await notifier.announce(silent, notices.merged);
      await refuse();
      await notifier.announce(silent, notices.parked);
      await away();
      await notifier.announce(silent, notices.merged);
      await restore();
      expect(await delivered()).toEqual([]);
    });

    it("takes the notice of a stopped queue, and either delivers it with its id and its kind or writes nothing", async () => {
      const { notifier, project, silent, notices, queueStop, delivered } = await made(make);
      await notifier.announce(silent, queueStop.notice);
      await notifier.announce(project, queueStop.notice);
      await notifier.announce(project, notices.parked);
      const told = queueStop.isTold ? [deliveryOf(queueStop.notice)] : [];
      expect(await delivered()).toEqual([...told, deliveryOf(notices.parked)]);
    });

    it("fails for the notice of a stopped queue only when it was to deliver it and was refused, and delivers it once when it is tried again", async () => {
      const { notifier, project, queueStop, delivered, refuse, restore } = await made(make);
      await refuse();
      expect(await isTaken(notifier.announce(project, queueStop.notice))).toBe(!queueStop.isTold);
      expect(await delivered()).toEqual([]);
      await restore();
      await notifier.announce(project, queueStop.notice);
      expect(await delivered()).toEqual(queueStop.isTold ? [deliveryOf(queueStop.notice)] : []);
    });

    it("fails for the notice of a stopped queue only when it was to deliver it and cannot reach the target", async () => {
      const { notifier, project, queueStop, delivered, away } = await made(make);
      await away();
      expect(await isTaken(notifier.announce(project, queueStop.notice))).toBe(!queueStop.isTold);
      expect(await delivered()).toEqual([]);
    });
  });
}
