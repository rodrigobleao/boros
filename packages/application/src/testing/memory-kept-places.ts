import { type KeptPlaces, KeptPlacesSchema } from "@boros/kernel";
import {
  type CheckOutOfTime,
  CheckOutOfTimeSchema,
  isRoundOfCheckNoted,
  type PlacesKeeper,
} from "../installation/kept-places.ts";

export type FactsOfPlaces = {
  readonly places?: KeptPlaces;
  readonly checkOutOfTime?: CheckOutOfTime;
};

export function keepFactsOfPlacesIn(tables: { factsOfPlaces: FactsOfPlaces }): PlacesKeeper {
  const lastCheckOutOfTime = () => CheckOutOfTimeSchema.safeParse(tables.factsOfPlaces.checkOutOfTime).data;
  return {
    keepPlaces: (places) => {
      tables.factsOfPlaces = { ...tables.factsOfPlaces, places };
    },
    keptPlaces: () => KeptPlacesSchema.safeParse(tables.factsOfPlaces.places).data,
    noteCheckOutOfTime: (checkOutOfTime) => {
      if (isRoundOfCheckNoted(lastCheckOutOfTime(), checkOutOfTime)) return;
      tables.factsOfPlaces = { ...tables.factsOfPlaces, checkOutOfTime };
    },
    lastCheckOutOfTime,
  };
}
