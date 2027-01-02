import type { EffectId, StreamId } from "@boros/kernel";
import { areSidesOfOneEntry, isWaitForRemote } from "../merge/sides-of-entry.ts";
import type { Application, PendingEffect } from "../ports.ts";
import type { StreamsUnderWay } from "../queue/stopped-queue.ts";

type CarriedEffect = { readonly pending: PendingEffect; readonly carried: Promise<void> };

function letsGoOnBeside(one: PendingEffect, other: PendingEffect): boolean {
  return one.stream !== other.stream || areSidesOfOneEntry(one, other);
}

export class EffectsUnderWay {
  private readonly effects = new Map<EffectId, CarriedEffect>();
  private readonly askingRemote = new Set<EffectId>();

  readonly streamsAtWorkHere: StreamsUnderWay = {
    has: (stream) => this.listStreamsAtWorkHere().has(stream),
  };

  listStreamsAtWorkHere(): ReadonlySet<StreamId> {
    const atWorkHere = this.listEffects().filter((each) => !isWaitForRemote(each));
    return new Set(atWorkHere.map(({ stream }) => stream));
  }

  listCarried(): readonly Promise<void>[] {
    return [...this.effects.values()].map(({ carried }) => carried);
  }

  keepUntilItEnds(pending: PendingEffect, carrying: Promise<void>): Promise<void> {
    const carried = carrying.finally(() => this.effects.delete(pending.id));
    this.effects.set(pending.id, { pending, carried });
    return carried;
  }

  watchQuestionsToRemote(app: Application, { id }: PendingEffect): Application {
    const { checks } = app;
    const watchUntilAnswered = async <Answer>(ask: () => Promise<Answer>): Promise<Answer> => {
      this.askingRemote.add(id);
      try {
        return await ask();
      } finally {
        this.askingRemote.delete(id);
      }
    };
    return {
      ...app,
      checks: {
        judge: (...question) => watchUntilAnswered(() => checks.judge(...question)),
        judgeTrunk: (...question) => watchUntilAnswered(() => checks.judgeTrunk(...question)),
        readJobsOfCommit: (...question) => checks.readJobsOfCommit(...question),
        listScheduledChecks: (...question) => checks.listScheduledChecks(...question),
      },
    };
  }

  chooseNextOfEachStream(
    asked: readonly PendingEffect[],
    pending: readonly PendingEffect[],
  ): PendingEffect[] {
    const waitedFor = new Set(pending.map(({ id }) => id));
    // why: a dropped wait that is not at the remote may still work in the folders of its stream; held by "lets the next work of its stream go on beside a dropped wait only while the remote is asked: %s"
    const isDroppedAtRemote = ({ id }: PendingEffect) => this.askingRemote.has(id) && !waitedFor.has(id);
    const underWay = this.listEffects().filter((each) => !isDroppedAtRemote(each));
    return asked.filter((each, index) =>
      [...underWay, ...asked.slice(0, index)].every((earlier) => letsGoOnBeside(earlier, each)),
    );
  }

  private listEffects(): readonly PendingEffect[] {
    return [...this.effects.values()].map(({ pending }) => pending);
  }
}
