import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { openApiOf } from "../openapi.ts";
import { ROUTES } from "../routes.ts";

const REFERENCE_FOLDER = join(import.meta.dirname, "..", "reference");

const WRITE_AGAIN =
  "If the change is meant, write the files again with `pnpm exec vitest run packages/api/src/tests/reference.test.ts -u`, then run `pnpm format`.";

const SHARED_SHAPES = ["Card", "Problem"] as const;

const STORED_EVENT_POINTER = { $ref: "#/components/schemas/StoredEvent" };

const DocumentSchema = z.object({
  paths: z.record(z.string(), z.record(z.string(), z.unknown())),
  components: z.object({ schemas: z.record(z.string(), z.unknown()) }),
});

const document = DocumentSchema.parse(JSON.parse(JSON.stringify(openApiOf(ROUTES, "0.5.0-test"))));

function referenceOfEachFile(): ReadonlyMap<string, unknown> {
  const files = new Map<string, unknown>();
  for (const route of ROUTES) {
    const method = route.method.toLowerCase();
    const path = `/v1${route.path}`;
    files.set(`${route.id}.json`, { method, path, operation: document.paths[path]?.[method] });
  }
  for (const shape of SHARED_SHAPES) files.set(`${shape}.json`, document.components.schemas[shape]);
  return files;
}

const expected = referenceOfEachFile();

type ReferenceFile =
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "read"; readonly content: unknown };

function readReferenceFile(name: string): ReferenceFile {
  const path = join(REFERENCE_FOLDER, name);
  if (!existsSync(path)) return { kind: "missing" };
  const text = readFileSync(path, "utf8");
  try {
    return { kind: "read", content: JSON.parse(text) };
  } catch {
    return { kind: "unreadable" };
  }
}

function contentOfReferenceFile(name: string): unknown {
  const file = readReferenceFile(name);
  return file.kind === "read" ? file.content : undefined;
}

const FAULT_OF_FILE: Readonly<Record<ReferenceFile["kind"], string>> = {
  missing: "is missing",
  unreadable: "is not JSON, as when two changes of it met",
  read: "differs from what the document says",
};

function isWritingFilesAgain(): boolean {
  return expect.getState().snapshotState.snapshotUpdateState === "all";
}

function holdsTheShapeOfAnEvent(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsTheShapeOfAnEvent);
  if (typeof value !== "object" || value === null) return false;
  const properties: unknown = Reflect.get(value, "properties");
  const isEvent =
    typeof properties === "object" && properties !== null && "meta" in properties && "body" in properties;
  return isEvent || Object.values(value).some(holdsTheShapeOfAnEvent);
}

describe("the reference files of the API", () => {
  for (const [name, reference] of expected) {
    it(`hold in ${name} what the document says`, () => {
      const written = readReferenceFile(name);
      const held = { kind: "read", content: reference };
      if (isWritingFilesAgain() && !isDeepStrictEqual(written, held)) {
        mkdirSync(REFERENCE_FOLDER, { recursive: true });
        writeFileSync(join(REFERENCE_FOLDER, name), `${JSON.stringify(reference, null, 2)}\n`);
        return;
      }
      expect(
        written,
        `packages/api/src/reference/${name} ${FAULT_OF_FILE[written.kind]}. ${WRITE_AGAIN}`,
      ).toStrictEqual(held);
    });
  }

  it("are all there is in the folder: one for each route, one for Card and one for Problem", () => {
    const strays = readdirSync(REFERENCE_FOLDER)
      .filter((name) => !expected.has(name))
      .map(
        (name) =>
          `packages/api/src/reference/${name} belongs to no route of ROUTES and to neither Card nor Problem: delete it.`,
      );
    expect(strays).toEqual([]);
  });

  it("hold no raw event: the feed and the events of a stream point at StoredEvent, which has no file", () => {
    expect(readdirSync(REFERENCE_FOLDER)).not.toContain("StoredEvent.json");
    const feed = z
      .object({
        operation: z.object({
          responses: z.object({
            "200": z.object({
              content: z.object({
                "text/event-stream": z.object({
                  schema: z.object({ properties: z.object({ data: z.unknown() }) }),
                }),
              }),
            }),
          }),
        }),
      })
      .parse(contentOfReferenceFile("followProject.json"));
    expect(feed.operation.responses["200"].content["text/event-stream"].schema.properties.data).toStrictEqual(
      STORED_EVENT_POINTER,
    );
    const events = z
      .object({
        operation: z.object({
          responses: z.object({
            "200": z.object({
              content: z.object({
                "application/json": z.object({
                  schema: z.object({ properties: z.object({ events: z.object({ items: z.unknown() }) }) }),
                }),
              }),
            }),
          }),
        }),
      })
      .parse(contentOfReferenceFile("listEvents.json"));
    expect(
      events.operation.responses["200"].content["application/json"].schema.properties.events.items,
    ).toStrictEqual(STORED_EVENT_POINTER);
    const holding = readdirSync(REFERENCE_FOLDER).filter((name) =>
      holdsTheShapeOfAnEvent(contentOfReferenceFile(name)),
    );
    expect(holding).toEqual([]);
  });
});
