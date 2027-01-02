import type { StreamId } from "@boros/kernel";
import { nameWorkWithStream, workOf } from "../agent/work.ts";
import type { Application, PendingEffect, Work, WorkTransaction } from "../ports.ts";
import type { StreamsUnderWay } from "../queue/stopped-queue.ts";

export type FinderOfStreamsLeftAtWork = {
  readonly findStreamsLeftAtWork: (pending: readonly PendingEffect[]) => ReadonlySet<StreamId>;
};

export const NO_WORK_LEFT_OUTSIDE: FinderOfStreamsLeftAtWork = { findStreamsLeftAtWork: () => new Set() };

class WorkOutsideNotListed extends Error {}

export class WorkLeftOutside implements FinderOfStreamsLeftAtWork {
  private readonly app: Pick<Application, "store" | "underWay">;
  private readonly carriedHere: StreamsUnderWay;
  private left: readonly Work[] | undefined;

  constructor(app: Pick<Application, "store" | "underWay">, carriedHere: StreamsUnderWay) {
    this.app = app;
    this.carriedHere = carriedHere;
  }

  lookAgainWhileAnyIsLeft(): void {
    if (this.left?.length !== 0) this.left = undefined;
  }

  findStreamsLeftAtWork(pending: readonly PendingEffect[]): ReadonlySet<StreamId> {
    if (this.left === undefined) throw new WorkOutsideNotListed();
    const left = new Set(this.left.map(nameWorkWithStream));
    const isLeft = (each: PendingEffect) => workOf(each).some((work) => left.has(nameWorkWithStream(work)));
    return new Set(pending.filter(isLeft).map(({ stream }) => stream));
  }

  async readStoreKnowingIt<Answer>(read: (tx: WorkTransaction) => Promise<Answer>): Promise<Answer> {
    const { store, underWay } = this.app;
    try {
      return await store.transaction(read);
    } catch (failure) {
      if (!(failure instanceof WorkOutsideNotListed)) throw failure;
    }
    // why: a process that dies while it lists the work outside would leave a transaction that never ends; held by "lists the work outside while no transaction is open"
    const listed = await underWay.list();
    this.left = listed.filter(({ ref }) => !this.carriedHere.has(ref.stream));
    return store.transaction(read);
  }
}
