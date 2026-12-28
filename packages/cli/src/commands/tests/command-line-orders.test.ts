import { askForWork, streamOf } from "@boros/application";
import { ActorIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  BLOG,
  ENDED_BADLY,
  ENDED_WELL,
  SHOP,
  said,
  useCommandLineBench,
} from "../../testing/command-line-bench.ts";
import type { PartsOfCommandLine } from "../command-table.ts";

const benchOfTest = useCommandLineBench();

const BOOKS = StreamIdSchema.parse("books");

const REQUEST = {
  stream: "books",
  intent: "Sell books in the shop.",
  steps: [{ title: "Add the book model", instructions: "Create it." }],
};

const REFUSED_FOR_ANOTHER_COMMIT = {
  kind: "rejected",
  rejection: { reason: "another_commit", status: "parked" },
} as const;

describe("boros submit", () => {
  it("records the request of the file in the project, and says that it was accepted", async () => {
    const bench = benchOfTest();
    const file = bench.write("request.json", REQUEST);
    expect(await bench.carryOut(["submit", file, ...bench.ofShop])).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual(
      bench.callsAroundApplication(["submit", bench.app, SHOP, REQUEST], ...said("books  accepted")),
    );
  });

  it("fails, and says why, when the request is refused", async () => {
    const bench = benchOfTest();
    const file = bench.write("request.json", REQUEST);
    const done = await bench.carryOut(["submit", file, ...bench.ofShop], {
      submit: async () => ({
        stream: BOOKS,
        result: { kind: "rejected", rejection: { reason: "already_planned", status: "merged" } },
      }),
    });
    expect(done).toEqual(ENDED_BADLY);
    expect(bench.calls).toStrictEqual(
      bench.callsAroundApplication(
        ["submit", bench.app, SHOP, REQUEST],
        ...said("books  rejected: already_planned, the stream is merged"),
      ),
    );
  });

  it("reads the request before it opens the installation, so that a wrong one opens none", async () => {
    const bench = benchOfTest();
    const wrong = bench.write("request.json", { steps: [] });
    const done = await bench.carryOut(["submit", wrong, ...bench.ofShop]);
    expect(done).toEqual({ ...ENDED_BADLY, errorOutput: expect.stringMatching(/^boros: /) });
    expect(done.errorOutput).toContain("intent");
    expect(bench.calls).toEqual([]);
  });
});

describe("an order to a stream", () => {
  it.each([
    [["cancel", "books"], { type: "CancelStream" }],
    [["cancel", "books", "--why", "Not now."], { type: "CancelStream", why: "Not now." }],
    [["cancel", "books", "--why", ""], { type: "CancelStream" }],
    [["resume", "books"], { type: "ResumeStream" }],
    [["authorize", "books"], { type: "AuthorizeStream" }],
    [["authorize", "books", "--commit", "0123456"], { type: "AuthorizeStream", head: "0123456" }],
  ])("of %j tells it %j, and says that it was accepted", async (words, order) => {
    const bench = benchOfTest();
    expect(await bench.carryOut([...words, ...bench.ofShop])).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual(
      bench.callsAroundApplication(["tell", bench.app, SHOP, "books", order], ...said("books  accepted"), [
        "sayKeptCommit",
        expect.any(Function),
        bench.app,
        SHOP,
        "books",
        { kind: "accepted", events: [] },
      ]),
    );
  });

  it("that is rejected fails, and says why and which commit the stream keeps", async () => {
    const bench = benchOfTest();
    const done = await bench.carryOut(["authorize", "books", "--commit", "0123456", ...bench.ofShop], {
      tell: async () => REFUSED_FOR_ANOTHER_COMMIT,
      sayKeptCommit: async (say) => say("the stream keeps commit 89abcdef01"),
    });
    expect(done).toEqual(ENDED_BADLY);
    expect(bench.calls).toStrictEqual(
      bench.callsAroundApplication(
        ["tell", bench.app, SHOP, "books", { type: "AuthorizeStream", head: "0123456" }],
        ...said("books  rejected: another_commit, the stream is parked"),
        ["sayKeptCommit", expect.any(Function), bench.app, SHOP, "books", REFUSED_FOR_ANOTHER_COMMIT],
        ...said("the stream keeps commit 89abcdef01"),
      ),
    );
  });
});

describe("boros history", () => {
  const readFromStore: Partial<PartsOfCommandLine> = { streamOf };

  it("says what happened to a stream of the project, a line for each event", async () => {
    const bench = benchOfTest();
    const ana = { kind: "person", id: ActorIdSchema.parse("ana") } as const;
    await askForWork(bench.app, { project: SHOP, actor: ana }, { stream: BOOKS, intent: "Sell books." });
    expect(await bench.carryOut(["history", "books", ...bench.ofShop], readFromStore)).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual(
      bench.callsAroundApplication(
        ["streamOf", bench.app, SHOP, "books"],
        ...said("1970-01-01T00:00:01.001Z  stream opened by ana: Sell books."),
      ),
    );
  });

  it("fails, and says so on the error output, when the project has no such stream", async () => {
    const bench = benchOfTest();
    const words = ["history", "books", "--project", bench.blog, "--data", bench.dataDir];
    const done = await bench.carryOut(words, readFromStore);
    expect(done).toEqual({ ...ENDED_BADLY, errorOutput: "boros: no stream books in project blog\n" });
    expect(bench.calls).toContainEqual(["streamOf", bench.app, BLOG, "books"]);
    expect(bench.calls.filter(([part]) => part === "output")).toEqual([]);
  });
});
