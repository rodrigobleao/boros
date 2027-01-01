import * as fc from "fast-check";
import { expect } from "vitest";
import type { CommitId } from "../plan/plan.ts";
import {
  chooseNextOfEntryBatch,
  type HappenedToEntryBatch,
  type KnownOfEntryBatch,
  KnownOfEntryBatchSchema,
  keepEntryBatchAfter,
  type NextOfEntryBatch,
} from "../scheduling/entry-batch.ts";
import { type StreamId, StreamIdSchema } from "../shared/ids.ts";
import { originNamed } from "./streams-with-logs.ts";
import { commitNumber } from "./walk.ts";

const SHOP = originNamed("acme", "shop");

export type TurnOfEntries = {
  readonly beside: "nothing" | "joins" | "joins_urgent" | "goes_away" | "comes_back" | "trunk_moves";
  readonly who: number;
  readonly isTold: boolean;
  readonly isRefused: boolean;
  readonly isReportedTwice: boolean;
};

export const ALL_GOES_WELL: TurnOfEntries = {
  beside: "nothing",
  who: 0,
  isTold: true,
  isRefused: false,
  isReportedTwice: false,
};

const often = (yes: number, no: number) =>
  fc.oneof({ weight: yes, arbitrary: fc.constant(true) }, { weight: no, arbitrary: fc.constant(false) });

export const turnsOfEntries: fc.Arbitrary<TurnOfEntries[]> = fc.array(
  fc.record({
    beside: fc.oneof(
      { weight: 12, arbitrary: fc.constant("nothing" as const) },
      { weight: 5, arbitrary: fc.constant("joins" as const) },
      {
        weight: 1,
        arbitrary: fc.constantFrom("joins_urgent", "goes_away", "comes_back", "trunk_moves"),
      },
    ),
    who: fc.nat(),
    isTold: fc.boolean(),
    isRefused: often(1, 5),
    isReportedTwice: often(1, 5),
  }),
  { minLength: 30, maxLength: 120, size: "max" },
);

export class TrunkOfBatches {
  readonly line: StreamId[] = [];
  readonly away: StreamId[] = [];
  readonly begun = new Set<StreamId>();
  readonly merged: StreamId[] = [];
  readonly heldBy = new Map<CommitId, readonly StreamId[]>();
  readonly passed = new Set<CommitId>();
  readonly holds = new Set<StreamId>();
  readonly seen = { largestEntry: 0, refusedBatches: 0, undone: 0, leftWhilePut: 0, urgentBehindBegun: 0 };
  known: KnownOfEntryBatch | undefined;
  mayHave: number;
  alone: readonly StreamId[] = [];
  created = 0;
  readonly number: number;

  constructor(number: number) {
    this.number = number;
    this.mayHave = number;
  }

  newHead(holding: readonly StreamId[]): CommitId {
    const head = commitNumber(this.heldBy.size + 1);
    this.heldBy.set(head, holding);
    return head;
  }

  tell(happened: HappenedToEntryBatch, turn: TurnOfEntries): void {
    this.known = keepEntryBatchAfter(this.known, happened);
    if (turn.isReportedTwice) this.known = keepEntryBatchAfter(this.known, happened);
  }

  takeOutOfLine(stream: StreamId): void {
    this.line.splice(this.line.indexOf(stream), 1);
    this.alone = this.alone.filter((other) => other !== stream);
    this.begun.delete(stream);
    this.away.push(stream);
  }

  joinLine(stream: StreamId, isUrgent: boolean): void {
    const lastBegun = this.line.findLastIndex((other) => this.begun.has(other));
    if (isUrgent && lastBegun >= 0) this.seen.urgentBehindBegun += 1;
    this.line.splice(isUrgent ? lastBegun + 1 : this.line.length, 0, stream);
  }

  happensBeside(turn: TurnOfEntries): void {
    const isEntering = this.known?.batch.stage === "entering";
    switch (turn.beside) {
      case "nothing":
        return;
      case "joins":
      case "joins_urgent":
        this.joinLine(StreamIdSchema.parse(`s${this.created++}`), turn.beside === "joins_urgent");
        return;
      case "goes_away": {
        const gone = this.line[turn.who % this.line.length];
        if (gone === undefined || isEntering) return;
        if (this.known?.batch.standing.some(({ stream }) => stream === gone)) this.seen.undone += 1;
        this.takeOutOfLine(gone);
        if (turn.isTold) this.tell({ kind: "left", stream: gone }, turn);
        else this.askWhoGoesOn();
        return;
      }
      case "comes_back": {
        const [back] = this.away.splice(0, 1);
        if (back !== undefined) this.joinLine(back, turn.isTold);
        return;
      }
      case "trunk_moves":
        if (!isEntering) this.tell({ kind: "trunk_moved_from_outside" }, turn);
    }
  }

  askWhoGoesOn(): NextOfEntryBatch | undefined {
    const [first, ...behind] = this.line;
    if (first === undefined) return undefined;
    const next = chooseNextOfEntryBatch({ ...SHOP, first, behind }, this.known, this.number);
    this.known = next.known;
    expect(KnownOfEntryBatchSchema.parse(JSON.parse(JSON.stringify(next.known)))).toEqual(next.known);
    expect(chooseNextOfEntryBatch({ ...SHOP, first, behind }, next.known, this.number)).toEqual(next);
    expect([next.line.first, ...next.line.behind].toSorted()).toEqual(this.line.toSorted());
    if (this.number === 1) expect(next.line).toEqual({ ...SHOP, first, behind });
    const { standing, left } = next.known.batch;
    const inBatch = [...standing.map(({ stream }) => stream), ...left];
    expect(new Set(inBatch).size).toBe(inBatch.length);
    expect(standing.length).toBeLessThanOrEqual(this.number);
    expect(standing.length).toBeLessThanOrEqual(this.alone.length > 0 ? 1 : this.mayHave);
    return next;
  }

  putStream(stream: StreamId, on: CommitId | undefined, turn: TurnOfEntries): void {
    this.begun.add(stream);
    if (turn.isRefused) {
      if (on !== undefined) this.seen.leftWhilePut += 1;
      const standing = this.known?.batch.standing;
      this.takeOutOfLine(stream);
      this.tell({ kind: "left", stream }, turn);
      expect(this.known?.batch.standing).toEqual(standing);
      return;
    }
    const under = on === undefined ? [...this.holds] : (this.heldBy.get(on) ?? []);
    const head = this.newHead([...under, stream]);
    if (on === undefined) this.tell({ kind: "put_on_trunk", stream, head }, turn);
    else this.tell({ kind: "put_on_last", stream, head, on }, turn);
  }

  judgeLast(head: CommitId, turn: TurnOfEntries): void {
    const standing = this.known?.batch.standing.map(({ stream }) => stream) ?? [];
    if (!turn.isRefused) {
      this.passed.add(head);
      this.tell({ kind: "passed", head }, turn);
      return;
    }
    this.tell({ kind: "refused", head }, turn);
    this.mayHave = 1;
    if (standing.length > 1) {
      this.seen.refusedBatches += 1;
      this.alone = standing;
      return;
    }
    for (const stream of standing) {
      this.takeOutOfLine(stream);
      this.tell({ kind: "left", stream }, turn);
    }
  }

  enterStream(stream: StreamId, head: CommitId, turn: TurnOfEntries): void {
    expect(stream).toBe(this.line[0]);
    expect(this.passed).toContain(head);
    if (this.known?.batch.stage === "passed") {
      const standing = this.known.batch.standing.map((stands) => stands.stream);
      expect(this.heldBy.get(head)).toEqual([...this.holds, ...standing]);
      this.tell({ kind: "began_to_enter", head }, turn);
      for (const entered of standing) this.holds.add(entered);
      this.mayHave = Math.min(this.number, Math.max(this.mayHave, standing.length + 1));
      this.seen.largestEntry = Math.max(this.seen.largestEntry, standing.length);
    }
    this.line.shift();
    this.alone = this.alone.filter((other) => other !== stream);
    this.merged.push(stream);
  }

  goOn(turn: TurnOfEntries): void {
    this.happensBeside(turn);
    const next = this.askWhoGoesOn();
    if (next === undefined) return;
    const { does, line } = next;
    switch (does.kind) {
      case "put_on_trunk":
        this.putStream(line.first, undefined, turn);
        return;
      case "put_on_last":
        this.putStream(line.first, does.on, turn);
        return;
      case "judged_as_last":
        this.judgeLast(does.head, turn);
        return;
      case "enter":
        this.enterStream(line.first, does.trunkGoesTo, turn);
        return;
    }
  }
}
