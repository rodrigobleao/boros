import { describe, expect, it } from "vitest";
import { PlacesSchema } from "./places.ts";

const OFF = { lowest: 1, loadLimit: 0, freeMemoryFloorMegabytes: 0 };

const accepts = (part: object) => expect(PlacesSchema.parse(part)).toEqual({ ...OFF, ...part });
const refuses = (part: object) => expect(PlacesSchema.safeParse(part).success).toBe(false);

describe("the block of the policy about places", () => {
  it("has one place at the lowest and no limit of the machine unless it says otherwise", () => {
    expect(PlacesSchema.parse({})).toEqual(OFF);
  });

  it("takes a whole number of places from one", () => {
    accepts({ lowest: 1 });
    accepts({ lowest: 2 });
    refuses({ lowest: 0 });
    refuses({ lowest: 1.5 });
  });

  it("takes any load from zero to ten thousand, also one that is not whole", () => {
    accepts({ loadLimit: 0 });
    accepts({ loadLimit: 7.5 });
    accepts({ loadLimit: 10_000 });
    refuses({ loadLimit: -0.5 });
    refuses({ loadLimit: 10_000.5 });
  });

  it("takes whole megabytes of free memory from zero to a hundred million", () => {
    accepts({ freeMemoryFloorMegabytes: 0 });
    accepts({ freeMemoryFloorMegabytes: 100_000_000 });
    refuses({ freeMemoryFloorMegabytes: -1 });
    refuses({ freeMemoryFloorMegabytes: 100_000_001 });
    refuses({ freeMemoryFloorMegabytes: 0.5 });
  });

  it("refuses a key that it does not know", () => {
    refuses({ highest: 3 });
  });
});
