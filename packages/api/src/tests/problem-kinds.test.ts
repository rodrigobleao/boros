import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { openApiOf } from "../openapi.ts";
import * as makers from "../problem.ts";
import { Problem } from "../problem.ts";
import { ROUTES } from "../routes.ts";

const DescribedKindsSchema = z.object({
  components: z.object({
    schemas: z.object({
      Problem: z.object({
        oneOf: z.array(
          z.object({
            properties: z.object({
              type: z.object({ const: z.string() }),
              title: z.object({ const: z.string() }),
              status: z.object({ const: z.number() }),
            }),
          }),
        ),
      }),
    }),
  }),
});

const described = DescribedKindsSchema.parse(
  openApiOf(ROUTES, "0.5.0-test"),
).components.schemas.Problem.oneOf.map(({ properties }) => ({
  type: properties.type.const,
  title: properties.title.const,
  status: properties.status.const,
}));

const madeByServer = Object.entries(makers)
  .filter(([name, maker]) => name !== "Problem" && typeof maker === "function")
  .map(([name, maker]) => {
    const made: unknown = Reflect.apply(maker, undefined, ["what went wrong"]);
    if (!(made instanceof Problem)) throw new Error(`${name} of problem.ts makes no Problem.`);
    const { type, title, status } = made.body();
    return { type, title, status };
  });

const sourceFolder = join(import.meta.dirname, "..");

describe("the kinds of problem that the document lists", () => {
  it("are every kind the server can make, each with its status and its title", () => {
    const missing = madeByServer
      .filter((made) => !described.some((kind) => kind.type === made.type))
      .map(
        ({ type, status, title }) =>
          `The server answers ${type} (${status}, "${title}"), and the document does not list it: describe it in PROBLEM_KINDS of packages/api/src/openapi.ts.`,
      );
    expect(missing).toEqual([]);
    expect(described).toEqual(expect.arrayContaining(madeByServer));
    expect(described).toHaveLength(madeByServer.length);
  });

  it("name each type once", () => {
    const types = described.map((kind) => kind.type);
    expect(new Set(types).size).toBe(types.length);
  });

  it("are learned from problem.ts, the one file that makes a problem", () => {
    expect(madeByServer.map((made) => made.type)).toContain("urn:boros:problem:too-many-followers");
    const elsewhere = readdirSync(sourceFolder, { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts") && path !== "problem.ts")
      .filter((path) => readFileSync(join(sourceFolder, path), "utf8").includes("new Problem("))
      .map(
        (path) =>
          `packages/api/src/${path} makes a Problem: make it with a function of packages/api/src/problem.ts, and describe its kind in PROBLEM_KINDS of packages/api/src/openapi.ts.`,
      );
    expect(elsewhere).toEqual([]);
  });
});
