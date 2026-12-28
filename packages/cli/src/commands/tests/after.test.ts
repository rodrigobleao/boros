import { streamOf } from "@boros/application";
import { TEST_PROJECT, testApplication } from "@boros/application/testing";
import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { EXIT_FAILED, EXIT_OK } from "../../constants.ts";
import { RequestSchema, submit, tell } from "../commands.ts";
import { sayResult } from "../orders.ts";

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

describe("a request file that says which cancelled stream it replaces", () => {
  const books = StreamIdSchema.parse("books");
  const again = { intent, stream: "books-again", replaces: "books" };

  async function submitBooksMapsAndPens() {
    const app = testApplication({});
    await submitAndSay(app, { intent, stream: "books" });
    await submitAndSay(app, mapsAfterBooks);
    await submitAndSay(app, { intent, stream: "pens", after: ["maps"] });
    return app;
  }

  it("is recorded, and the stream that waited on the old one waits on the new one", async () => {
    const app = await submitBooksMapsAndPens();
    await tell(app, TEST_PROJECT, books, { type: "CancelStream" });
    expect(await submitAndSay(app, again)).toEqual({ code: EXIT_OK, lines: ["books-again  accepted"] });
    const reading = await streamOf(app, TEST_PROJECT, StreamIdSchema.parse("maps"));
    expect(reading?.history.map(({ body }) => body)).toEqual([
      { type: "StreamOpened", intent, after: ["books"] },
      { type: "AfterReplaced", replaced: "books", replacement: "books-again" },
    ]);
  });

  it.each([
    {
      which: "one that nobody cancelled",
      more: { replaces: "maps" },
      line: "it may not replace maps, which was neither cancelled nor told to stop",
    },
    {
      which: "one that the project does not have",
      more: { replaces: "nowhere" },
      line: "it may not replace nowhere, which is no stream of this project",
    },
    {
      which: "one it comes after",
      more: { after: ["books"] },
      line: "it may not replace books and come after books",
    },
    {
      which: "one that a stream it comes after waits on",
      more: { after: ["pens"] },
      line: "it may not replace books and come after pens, which waits on books itself or through other streams",
    },
  ])("is refused with its own words, and opens none, when it replaces $which", async ({ more, line }) => {
    const app = await submitBooksMapsAndPens();
    await tell(app, TEST_PROJECT, books, { type: "CancelStream" });
    expect(await submitAndSay(app, { ...again, ...more })).toEqual({
      code: EXIT_FAILED,
      lines: [`books-again  refused: ${line}`],
    });
    expect(await streamOf(app, TEST_PROJECT, StreamIdSchema.parse("books-again"))).toBeUndefined();
  });
});
