import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  BLOG,
  ENDED_BADLY,
  ENDED_WELL,
  SHOP,
  said,
  useCommandLineBench,
} from "../../testing/command-line-bench.ts";
import {
  askFor,
  DRAIN,
  OF_ALL,
  OF_SHOP,
  orderStanding,
  PAUSE,
  readOrders,
  refusedAsUsage,
  SINCE,
} from "../../testing/hold-back-bench.ts";

const benchOfTest = useCommandLineBench();

describe("boros drain", () => {
  it.each([
    [[], "the project shop", OF_SHOP, []],
    [["books", "maps"], "the project shop", OF_SHOP, ["books", "maps"]],
    [["--all"], "the installation", OF_ALL, []],
    [["books", "--all"], "the installation", OF_ALL, ["books"]],
  ])("with %j drains %s, and says how many streams go on and wait", async (words, name, scope, names) => {
    const bench = benchOfTest();
    const done = await bench.carryOut(["drain", ...words, ...bench.ofShop], {
      giveOrderToDrain: async () => ({
        kind: "given",
        order: orderStanding(scope, DRAIN),
        streams: { goingOn: 1, waiting: 3 },
      }),
    });
    expect(done).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual(
      bench.callsAroundApplication(
        ["giveOrderToDrain", bench.app, scope, names],
        ...said(`${name} is draining from now on: 1 stream going on, 3 waiting`),
      ),
    );
  });

  it("given again, says that it already stood and since when, and ends well", async () => {
    const bench = benchOfTest();
    const done = await bench.carryOut(["drain", ...bench.ofShop], {
      giveOrderToDrain: async () => ({
        kind: "stood_already",
        order: orderStanding(OF_SHOP, DRAIN),
        streams: { goingOn: 2, waiting: 0 },
      }),
    });
    expect(done).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual(
      bench.callsAroundApplication(
        ["giveOrderToDrain", bench.app, OF_SHOP, []],
        ...said(`the project shop is draining already, since ${SINCE}: 2 streams going on, 0 waiting`),
      ),
    );
  });

  it("refuses each name that is no stream of the scope in one sentence, and records nothing", async () => {
    const bench = benchOfTest();
    await askFor(bench, SHOP, "books");
    await askFor(bench, BLOG, "of-the-blog");
    const words = ["drain", "books", "of-the-blog", "nowhere"];
    expect(await bench.carryOut([...words, ...bench.ofShop])).toEqual(ENDED_BADLY);
    expect(bench.calls.filter(([part]) => part === "output")).toEqual(
      said(
        "refused: of-the-blog is no stream of the project shop, so nothing was ordered",
        "refused: nowhere is no stream of the project shop, so nothing was ordered",
      ),
    );
    bench.calls.length = 0;
    expect(await bench.carryOut([...words, "--all", ...bench.ofShop])).toEqual(ENDED_BADLY);
    expect(bench.calls.filter(([part]) => part === "output")).toEqual(
      said("refused: nowhere is no stream of the installation, so nothing was ordered"),
    );
    expect([...(await readOrders(bench, OF_SHOP)), ...(await readOrders(bench, OF_ALL))]).toEqual([]);
  });

  it("refuses a word that is no stream id as cancel does, and opens no installation", async () => {
    const bench = benchOfTest();
    expect(await bench.carryOut(["drain", "books", "not a stream", ...bench.ofShop])).toEqual(
      refusedAsUsage(
        '"not a stream" is not a stream id: a stream id is made of letters, digits, "-" and "_", begins with a letter or a digit, and has at most 64 characters',
      ),
    );
    expect(bench.calls).toEqual([]);
  });

  it("names up to 100 streams, and is refused with one more before it opens the installation", async () => {
    const bench = benchOfTest();
    const names = Array.from({ length: 101 }, (_, index) => `stream-${index}`);
    expect(await bench.carryOut(["drain", ...names, ...bench.ofShop])).toEqual(
      refusedAsUsage("drain names at most 100 streams, and was given 101"),
    );
    expect(bench.calls).toEqual([]);
    expect(await bench.carryOut(["drain", ...names.slice(1), ...bench.ofShop])).toEqual(ENDED_BADLY);
    expect(bench.calls.filter(([part]) => part === "output")).toHaveLength(100);
  });
});

describe("boros pause", () => {
  it.each([
    [[], "the project shop", OF_SHOP],
    [["--all"], "the installation", OF_ALL],
  ])("with %j pauses %s, and says how many runs and gates it ended", async (words, name, scope) => {
    const bench = benchOfTest();
    const order = orderStanding(scope, PAUSE);
    const done = await bench.carryOut(["pause", ...words, ...bench.ofShop], {
      giveOrderToPause: async () => ({ kind: "given", order, ended: 2, notEnded: [] }),
    });
    expect(done).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual(
      bench.callsAroundApplication(
        ["giveOrderToPause", bench.app, scope],
        ...said(
          `${name} is paused from now on: runs and gates under way that were ended, with their work kept: 2`,
        ),
      ),
    );
  });

  it("given again, says that it already stood and since when, and ends well", async () => {
    const bench = benchOfTest();
    const order = orderStanding(OF_SHOP, PAUSE);
    const done = await bench.carryOut(["pause", ...bench.ofShop], {
      giveOrderToPause: async () => ({ kind: "stood_already", order, ended: 0, notEnded: [] }),
    });
    expect(done).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual(
      bench.callsAroundApplication(
        ["giveOrderToPause", bench.app, OF_SHOP],
        ...said(
          `the project shop is paused already, since ${SINCE}: runs and gates under way that were ended, with their work kept: 0`,
        ),
      ),
    );
  });

  it("fails, and says on the error output what may still go on, when it could not end all of it", async () => {
    const bench = benchOfTest();
    const order = orderStanding(OF_SHOP, PAUSE);
    const notEnded = ["The run r of the stream books may still go on: gone", "The gates g may too."];
    const done = await bench.carryOut(["pause", ...bench.ofShop], {
      giveOrderToPause: async () => ({ kind: "given", order, ended: 1, notEnded }),
    });
    expect(done).toEqual({ ...ENDED_BADLY, errorOutput: notEnded.map((why) => `boros: ${why}\n`).join("") });
    expect(bench.calls).toContainEqual([
      "output",
      "the project shop is paused from now on: runs and gates under way that were ended, with their work kept: 1\n",
    ]);
  });

  it("says each name that the application refuses, and fails", async () => {
    const bench = benchOfTest();
    const done = await bench.carryOut(["pause", ...bench.ofShop], {
      giveOrderToPause: async () => ({
        kind: "refused",
        namesOutsideScope: [StreamIdSchema.parse("books")],
        ended: 0,
        notEnded: [],
      }),
    });
    expect(done).toEqual(ENDED_BADLY);
    expect(bench.calls.filter(([part]) => part === "output")).toEqual(
      said("refused: books is no stream of the project shop, so nothing was ordered"),
    );
  });
});
