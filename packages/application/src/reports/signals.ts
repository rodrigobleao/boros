import type { StoredEvent } from "../ports.ts";
import type { Days, Signal, SignalsLeftOut } from "../readings/signal.ts";
import { findCostlySessions } from "./signals-of-costs.ts";
import { findCausesOfParks, findWaitsForPerson } from "./signals-of-parks.ts";
import { findRefusedTestFiles } from "./signals-of-test-files.ts";

const MAX_SIGNALS_OF_A_KIND = 5;

export type SignalsOfDays = {
  readonly signals: Signal[];
  readonly signalsLeftOut: SignalsLeftOut[];
};

function countSignalsLeftOut(ofOneKind: readonly Signal[]): SignalsLeftOut[] {
  const leftOut = ofOneKind.slice(MAX_SIGNALS_OF_A_KIND);
  return leftOut.slice(0, 1).map(({ kind }) => ({ kind, count: leftOut.length }));
}

export function findSignalsOfDays(histories: readonly (readonly StoredEvent[])[], days: Days): SignalsOfDays {
  const kinds: readonly (readonly Signal[])[] = [
    findWaitsForPerson(histories, days),
    findCausesOfParks(histories, days),
    findCostlySessions(histories, days),
    findRefusedTestFiles(histories, days),
  ];
  return {
    signals: kinds.flatMap((ofOneKind) => ofOneKind.slice(0, MAX_SIGNALS_OF_A_KIND)),
    signalsLeftOut: kinds.flatMap(countSignalsLeftOut),
  };
}
