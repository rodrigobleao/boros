import { describe, expect, it } from "vitest";
import { openApiOf } from "../openapi.ts";
import { ROUTES } from "../routes.ts";

describe("the list of routes", () => {
  it("says of every route that is not a GET that it records something", () => {
    const silent = ROUTES.filter((route) => route.method !== "GET" && route.records !== true).map(
      ({ id }) =>
        `${id} is not a GET and does not say that it records something: add \`records: true\` to it in packages/api/src/routes.ts, or a version on trial takes what it may lose.`,
    );
    expect(silent).toEqual([]);
  });

  it("says it of no reading, which a version on trial answers", () => {
    expect(ROUTES.filter((route) => route.records).map(({ id }) => id)).toEqual([
      "submitWork",
      "cancelStream",
      "resumeStream",
      "authorizeStream",
    ]);
  });

  it("has the document say of each that records something how a version on trial refuses it", () => {
    const recording = ROUTES.filter((route) => route.records);
    expect(recording).toHaveLength(4);
    for (const route of recording) {
      expect(openApiOf(ROUTES, "0.5.0-test")).toMatchObject({
        paths: {
          [`/v1${route.path}`]: {
            [route.method.toLowerCase()]: {
              responses: {
                "503": {
                  description:
                    "This version of boros is still proving itself, and nothing was recorded. Retry-After says in how many seconds to send the same request again.",
                  content: {
                    "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } },
                  },
                },
              },
            },
          },
        },
      });
    }
  });
});
