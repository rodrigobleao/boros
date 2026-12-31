import type { EffectId, StreamId } from "@boros/kernel";
import { areSidesOfOneEntry, isWaitForRemote } from "../merge/sides-of-entry.ts";
import type { PendingEffect } from "../ports.ts";
import type { StreamsUnderWay } from "../queue/stopped-queue.ts";

type CarriedEffect = { readonly pending: PendingEffect; readonly carried: Promise<void> };

function letsGoOnBeside(one: PendingEffect, other: PendingEffect): boolean {
  return one.stream !== other.stream || areSidesOfOneEntry(one, other);
}

export class EffectsUnderWay {
  private readonly effects = new Map<EffectId, CarriedEffect>();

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

  chooseNextOfEachStream(asked: readonly PendingEffect[]): PendingEffect[] {
    const underWay = this.listEffects();
    return asked.filter((each, index) =>
      [...underWay, ...asked.slice(0, index)].every((earlier) => letsGoOnBeside(earlier, each)),
    );
  }

  private listEffects(): readonly PendingEffect[] {
    return [...this.effects.values()].map(({ pending }) => pending);
  }
}
