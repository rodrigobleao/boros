import { describe, expect, it } from "vitest";
import { subjectThatEnded } from "../../log/troubles.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { TroublesHeldBack } from "../waits-to-give-up.ts";

const MAP = subjectThatEnded("the map");

describe("troubles held back", () => {
  it("are told once, in the order they came, when that is asked for", () => {
    const troubles = new RecordedTroubles();
    const held = new TroublesHeldBack(troubles);
    held.tell(MAP, ["It is gone."]);
    held.tell(MAP, []);
    expect(troubles.told).toEqual([]);
    held.tellWhatWasHeldBack();
    held.tellWhatWasHeldBack();
    expect(troubles.told).toEqual([
      { about: "the map", wrong: ["It is gone."] },
      { about: "the map", wrong: [] },
    ]);
    expect(troubles.kindOfEachSubject.get("the map")).toBe("ended");
  });

  it("are heard by whoever listens to the troubles, until they stop listening", () => {
    const held = new TroublesHeldBack(new RecordedTroubles());
    const heard: string[] = [];
    const stopListening = held.hearEachTelling(({ about }) => heard.push(about));
    held.tell(MAP, []);
    held.tellWhatWasHeldBack();
    stopListening();
    held.tell(MAP, []);
    held.tellWhatWasHeldBack();
    expect(heard).toEqual(["the map"]);
  });
});
