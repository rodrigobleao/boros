import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stored } from "../../testing/stored.ts";
import { listPartsToOpen } from "../parts-to-open.ts";

const original = StreamIdSchema.parse("shop");
const INTENT = "Sell books in the shop.";
const ASSUMPTIONS = ["Prices are in cents."];
const EVIDENCE = ["The page of books took 9 seconds to open."];

const model = { title: "Add the model", instructions: "Create the book model." };
const endpoint = { title: "Add the endpoint", instructions: "Expose the books." };
const page = { title: "Add the page", instructions: "Show the books." };
const search = { title: "Add the search", instructions: "Find a book by its title." };
const basket = { title: "Add the basket", instructions: "Keep the books to buy." };

function listPartsOfDivision(plan: object[], division: object) {
  const request = { intent: INTENT, assumptions: ASSUMPTIONS, evidence: EVIDENCE, autonomy: "T2" };
  const planned = { type: "StreamPlanned", ...request, plan, after: ["named-first"] };
  return listPartsToOpen(
    original,
    [],
    [stored("shop", 1, 1, planned), stored("shop", 2, 1, { type: "StreamDivided", ...division })],
  );
}

const opening = {
  type: "PlanStream",
  intent: INTENT,
  assumptions: ASSUMPTIONS,
  evidence: EVIDENCE,
  autonomy: "T2",
};

describe("the parts that a division opens", () => {
  it("hold the next steps of the plan, as many as the division says of each, in the order of the plan", () => {
    const parts = ["shop-1", "shop-2", "shop-3"];
    const plan = [model, endpoint, page, search, basket];
    expect(listPartsOfDivision(plan, { parts, stepsOfParts: [2, 2, 1] })).toStrictEqual([
      {
        stream: "shop-1",
        command: {
          ...opening,
          plan: [model, endpoint],
          after: ["named-first"],
          part: { original: "shop", number: 1, count: 3 },
        },
      },
      {
        stream: "shop-2",
        command: {
          ...opening,
          plan: [page, search],
          after: ["shop-1"],
          part: { original: "shop", number: 2, count: 3 },
        },
      },
      {
        stream: "shop-3",
        command: {
          ...opening,
          plan: [basket],
          after: ["shop-2"],
          part: { original: "shop", number: 3, count: 3 },
        },
      },
    ]);
  });

  it("hold what the division says also when a later part holds more than an earlier one", () => {
    const division = { parts: ["shop-1", "shop-2"], stepsOfParts: [1, 3] };
    const plans = listPartsOfDivision([model, endpoint, page, search], division).map(
      ({ command }) => command.plan,
    );
    expect(plans).toStrictEqual([[model], [endpoint, page, search]]);
  });

  it("hold one step each when the division does not say how many, as in every older log", () => {
    const parts = ["shop-1", "shop-2", "shop-3"];
    expect(listPartsOfDivision([model, endpoint, page], { parts })).toStrictEqual([
      {
        stream: "shop-1",
        command: {
          ...opening,
          plan: [model],
          after: ["named-first"],
          part: { original: "shop", number: 1, count: 3 },
        },
      },
      {
        stream: "shop-2",
        command: {
          ...opening,
          plan: [endpoint],
          after: ["shop-1"],
          part: { original: "shop", number: 2, count: 3 },
        },
      },
      {
        stream: "shop-3",
        command: {
          ...opening,
          plan: [page],
          after: ["shop-2"],
          part: { original: "shop", number: 3, count: 3 },
        },
      },
    ]);
  });
});
