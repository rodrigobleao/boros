import { describe, expect, it } from "vitest";
import { CardIds } from "./card-ids";
import { Db } from "./database";

const registry = () => new CardIds(new Db(":memory:"));

describe("card ids", () => {
  it("gives a placeholder the area's next number", () => {
    expect(registry().assign("app", ["WEB-4", "API-9"], ["WEB-?1", "WEB-?2", "DB-?1"])).toEqual([
      "WEB-5",
      "WEB-6",
      "DB-1",
    ]);
  });

  it("keeps a free id and never gives it to a placeholder", () => {
    expect(registry().assign("app", [], ["WEB-?1", "WEB-1"])).toEqual(["WEB-2", "WEB-1"]);
  });

  it("replaces a taken id with the area's next number", () => {
    expect(registry().assign("app", ["WEB-1", "WEB-3"], ["WEB-1"])).toEqual(["WEB-4"]);
  });

  it("never gives an id twice, even before the board has it", () => {
    const ids = registry();
    expect(ids.assign("app", [], ["WEB-?1"])).toEqual(["WEB-1"]);
    expect(ids.assign("app", [], ["WEB-?1"])).toEqual(["WEB-2"]);
  });

  it("numbers each project on its own", () => {
    const ids = registry();
    ids.assign("app", [], ["WEB-?1"]);
    expect(ids.assign("other", [], ["WEB-?1"])).toEqual(["WEB-1"]);
  });

  it("gives a released id again", () => {
    const ids = registry();
    ids.release("app", ids.assign("app", [], ["WEB-?1"]));
    expect(ids.assign("app", [], ["WEB-?1"])).toEqual(["WEB-1"]);
  });
});
