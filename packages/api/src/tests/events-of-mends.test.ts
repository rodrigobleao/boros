import { describe, expect, it } from "vitest";
import { openApiOf } from "../openapi.ts";
import { EventSchema, ROUTES } from "../routes.ts";

const lines = [{ path: "src/price.ts", line: 12, wrong: "`round();` left out" }];
const meta = {
  id: "event-7",
  organization: "acme",
  project: "shop",
  stream: "search",
  sequence: 7,
  occurredAt: 1_700_000_000_000,
  actor: { kind: "service", id: "boros" },
  causedBy: "effect-7",
};

describe("the events that say how a refusal of the whole change is mended", () => {
  it.each([
    { type: "ShortMendOpened", commit: "a".repeat(40), lines },
    { type: "MendWent", way: { kind: "short" } },
    { type: "MendWent", way: { kind: "whole", why: { kind: "too_many_lines", count: 9, limit: 5 } } },
  ])("are answered whole, and are in the document: %o", (body) => {
    expect(EventSchema.parse({ meta, body }).body).toStrictEqual(body);
    const type = { type: "string", const: body.type };
    expect(openApiOf(ROUTES, "0.6.0-test")).toMatchObject({
      components: {
        schemas: {
          StoredEvent: {
            properties: {
              body: {
                oneOf: expect.arrayContaining([
                  expect.objectContaining({ properties: expect.objectContaining({ type }) }),
                ]),
              },
            },
          },
        },
      },
    });
  });
});
