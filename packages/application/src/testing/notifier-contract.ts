import { describe, expect, it } from "vitest";
import type { NoticeOfNoStream, Notifier } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { Notice } from "../reports/notice.ts";
import { DRAIN_ENDED_NOTICE, QUEUE_STOP_NOTICE } from "./notices.ts";

export type Delivery =
  | { readonly id: string; readonly ending: Notice["ending"] }
  | { readonly id: string; readonly kind: NoticeOfNoStream["kind"] };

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
  readonly toldOfNoStream: boolean;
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

const deliveryOf = (notice: Notice | NoticeOfNoStream): Delivery =>
  "kind" in notice ? { id: notice.id, kind: notice.kind } : { id: notice.id, ending: notice.ending };

const NOTICES_OF_NO_STREAM = [
  { of: "a stopped queue", notice: QUEUE_STOP_NOTICE },
  { of: "a drain that ended its work", notice: DRAIN_ENDED_NOTICE },
];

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

    it.each(NOTICES_OF_NO_STREAM)(
      "takes the notice of $of, and either delivers it with its id and its kind or writes nothing",
      async ({ notice }) => {
        const { notifier, project, silent, notices, toldOfNoStream, delivered } = await made(make);
        await notifier.announce(silent, notice);
        await notifier.announce(project, notice);
        await notifier.announce(project, notices.parked);
        const told = toldOfNoStream ? [deliveryOf(notice)] : [];
        expect(await delivered()).toEqual([...told, deliveryOf(notices.parked)]);
      },
    );

    it.each(NOTICES_OF_NO_STREAM)(
      "fails for the notice of $of only when it was to deliver it and was refused, and delivers it once when it is tried again",
      async ({ notice }) => {
        const { notifier, project, toldOfNoStream, delivered, refuse, restore } = await made(make);
        await refuse();
        expect(await isTaken(notifier.announce(project, notice))).toBe(!toldOfNoStream);
        expect(await delivered()).toEqual([]);
        await restore();
        await notifier.announce(project, notice);
        expect(await delivered()).toEqual(toldOfNoStream ? [deliveryOf(notice)] : []);
      },
    );

    it.each(NOTICES_OF_NO_STREAM)(
      "fails for the notice of $of only when it was to deliver it and cannot reach the target",
      async ({ notice }) => {
        const { notifier, project, toldOfNoStream, delivered, away } = await made(make);
        await away();
        expect(await isTaken(notifier.announce(project, notice))).toBe(!toldOfNoStream);
        expect(await delivered()).toEqual([]);
      },
    );
  });
}
