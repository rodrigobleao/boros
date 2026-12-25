import { streamOf } from "@boros/application";
import { TEST_PROJECT, testApplication } from "@boros/application/testing";
import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { RequestSchema, submit } from "./commands.ts";
import { EXIT_FAILED, EXIT_OK } from "./constants.ts";
import { sayResult } from "./orders.ts";

const intent = "Sell maps in the shop.";
const mapsAfterBooks = { intent, stream: "maps", after: ["books"] };

async function submitAndSay(app: Parameters<typeof submit>[0], written: unknown) {
  const { stream, result } = await submit(app, TEST_PROJECT, RequestSchema.parse(written));
  const lines: string[] = [];
  return { code: sayResult((line) => lines.push(line), stream, result), lines };
}

describe("a request file that names the streams its own comes after", () => {
  it("is refused with the name when there is no such stream, and opens none", async () => {
    const app = testApplication({});
    expect(await submitAndSay(app, mapsAfterBooks)).toEqual({
      code: EXIT_FAILED,
      lines: ["maps  refused: it may not come after books, which is no other stream of this project"],
    });
    expect(await streamOf(app, TEST_PROJECT, StreamIdSchema.parse("maps"))).toBeUndefined();
  });

  it("is recorded with them when they are there", async () => {
    const app = testApplication({});
    await submitAndSay(app, { intent, stream: "books" });
    expect(await submitAndSay(app, mapsAfterBooks)).toEqual({ code: EXIT_OK, lines: ["maps  accepted"] });
    const reading = await streamOf(app, TEST_PROJECT, StreamIdSchema.parse("maps"));
    expect(reading?.history.map(({ body }) => body)).toEqual([
      { type: "StreamOpened", intent, after: ["books"] },
    ]);
  });
});
