import { type CommitId, CommitIdSchema, type Place, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type ChangeRecord, type ChangeRecords, offeredBranchOf } from "../merge/change-record.ts";
import type { ProjectConfig } from "../project/project.ts";

/** A record as the forge holds it, read back the way anyone who reads the project sees it. */
export type HeldRecord = {
  readonly place: Place;
  /** The branch of the remote that the record takes its change from. */
  readonly head: string;
  readonly title: string;
  readonly open: boolean;
};

export type RecordsUnderTest = {
  readonly records: ChangeRecords;
  /** A project that asks for a record of each change that enters its trunk. */
  readonly project: ProjectConfig;
  /** From now on the remote holds this commit on the branch of the stream, as a forge needs before it records it. */
  pushed(stream: StreamId, commit: CommitId): void | Promise<void>;
  /** Every record that the forge holds, open or closed. */
  held(): readonly HeldRecord[] | Promise<readonly HeldRecord[]>;
};

const BOOKS = StreamIdSchema.parse("books");
const MAPS = StreamIdSchema.parse("maps");
const FIRST = CommitIdSchema.parse("a".repeat(40));
const SECOND = CommitIdSchema.parse("b".repeat(40));
const THIRD = CommitIdSchema.parse("c".repeat(40));

/** The sentence that a record is closed with, the way boros says it. */
const WHY =
  "boros will not take this change into the trunk: the stream spent more than was forecast, and the analyst that read it said to end it.";

/** The record of a change of a stream, as the application asks for it, with the title and the text it is given. */
function recordOf(stream: StreamId, commit: CommitId, title: string): ChangeRecord {
  return {
    stream,
    commit,
    head: offeredBranchOf(stream),
    base: "main",
    title,
    body: `What was asked of ${stream}, and what judged it, at ${commit}.`,
    openedBy: undefined,
  };
}

/** Takes the commit to the remote, then asks for its record. */
async function opened(under: RecordsUnderTest, record: ChangeRecord): Promise<Place> {
  await under.pushed(record.stream, record.commit);
  return under.records.open(under.project, record);
}

/** The records that the forge holds of one stream. */
async function heldOf(under: RecordsUnderTest, stream: StreamId): Promise<HeldRecord[]> {
  return (await under.held()).filter((held) => held.head === offeredBranchOf(stream));
}

/**
 * What every forge that records changes owes the application, whatever stands behind it. An
 * adapter calls this from its own tests, with a forge that needs no network.
 */
export function describeChangeRecords(
  name: string,
  make: () => RecordsUnderTest | Promise<RecordsUnderTest>,
): void {
  describe(`${name}, as the records of a forge`, () => {
    it("opens one record for a stream, with the title it is asked with, and answers where it is seen", async () => {
      const under = await make();
      const place = await opened(under, recordOf(BOOKS, FIRST, "Sell books"));

      const held = await heldOf(under, BOOKS);
      expect(held).toHaveLength(1);
      expect(held[0]).toMatchObject({ title: "Sell books", open: true });
      expect(held[0]?.place).toStrictEqual(place);
    });

    it("finds the same record when asked again for the stream, as after a crash, and answers the same place", async () => {
      const under = await make();
      const record = recordOf(BOOKS, FIRST, "Sell books");
      const place = await opened(under, record);
      expect(await under.records.open(under.project, record)).toStrictEqual(place);

      const held = await heldOf(under, BOOKS);
      expect(held).toHaveLength(1);
      expect(held[0]).toMatchObject({ title: "Sell books", open: true });
    });

    it("gives the one record of the stream the newer title when asked again with another commit", async () => {
      const under = await make();
      const place = await opened(under, recordOf(BOOKS, FIRST, "Sell books"));
      expect(await opened(under, recordOf(BOOKS, SECOND, "Sell books and maps"))).toStrictEqual(place);

      const held = await heldOf(under, BOOKS);
      expect(held).toHaveLength(1);
      expect(held[0]).toMatchObject({ title: "Sell books and maps", open: true });
      expect(held[0]?.place).toStrictEqual(place);
    });

    it("keeps one record for each stream", async () => {
      const under = await make();
      const books = await opened(under, recordOf(BOOKS, FIRST, "Sell books"));
      const maps = await opened(under, recordOf(MAPS, SECOND, "Draw maps"));

      expect(maps).not.toStrictEqual(books);
      expect(await heldOf(under, BOOKS)).toHaveLength(1);
      expect(await heldOf(under, MAPS)).toEqual([
        { place: maps, head: offeredBranchOf(MAPS), title: "Draw maps", open: true },
      ]);
    });

    it("closes the open record of a branch, and closing it again changes nothing more", async () => {
      const under = await make();
      const place = await opened(under, recordOf(BOOKS, FIRST, "Sell books"));
      await under.records.close(under.project, offeredBranchOf(BOOKS), WHY);
      const closed = await heldOf(under, BOOKS);
      expect(closed).toHaveLength(1);
      expect(closed[0]).toMatchObject({ place, title: "Sell books", open: false });

      await under.records.close(under.project, offeredBranchOf(BOOKS), WHY);
      expect(await heldOf(under, BOOKS)).toEqual(closed);
    });

    it("closes nothing, opens nothing and touches no other record for a branch that has none", async () => {
      const under = await make();
      await opened(under, recordOf(BOOKS, FIRST, "Sell books"));
      const before = await under.held();

      await under.records.close(under.project, offeredBranchOf(MAPS), WHY);
      expect(await under.held()).toEqual(before);
      expect(await heldOf(under, MAPS)).toEqual([]);
    });

    it("leaves one open record of a stream that goes on after its record was closed, and keeps the first one", async () => {
      const under = await make();
      const first = await opened(under, recordOf(BOOKS, FIRST, "Sell books"));
      await under.records.close(under.project, offeredBranchOf(BOOKS), WHY);

      const again = await opened(under, recordOf(BOOKS, SECOND, "Sell books again"));
      const held = await heldOf(under, BOOKS);
      const open = held.filter((record) => record.open);
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({ place: again, title: "Sell books again" });
      // The forge may open the first one again, or open a new one and keep the first one, closed.
      const reopened = held.length === 1;
      expect(reopened ? again : held.find((record) => !record.open)?.place).toStrictEqual(first);
      expect(held).toHaveLength(reopened ? 1 : 2);
    });

    it("answers the same place when asked once more right after a record was opened again", async () => {
      const under = await make();
      await opened(under, recordOf(BOOKS, FIRST, "Sell books"));
      await under.records.close(under.project, offeredBranchOf(BOOKS), WHY);
      const again = await opened(under, recordOf(BOOKS, SECOND, "Sell books again"));
      const before = await heldOf(under, BOOKS);

      expect(await opened(under, recordOf(BOOKS, THIRD, "Sell books at last"))).toStrictEqual(again);
      const held = await heldOf(under, BOOKS);
      expect(held).toHaveLength(before.length);
      expect(held.filter((record) => record.open)).toEqual([
        { place: again, head: offeredBranchOf(BOOKS), title: "Sell books at last", open: true },
      ]);
    });
  });
}
