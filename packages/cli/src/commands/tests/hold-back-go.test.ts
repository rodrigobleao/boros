import type { OrderToHoldBack, ScopeOfOrder } from "@boros/application";
import { describe, expect, it } from "vitest";
import { BLOG, ENDED_WELL, SHOP, said, useCommandLineBench } from "../../testing/command-line-bench.ts";
import {
  askFor,
  DRAIN,
  OF_ALL,
  OF_SHOP,
  orderStanding,
  PAUSE,
  readOrders,
  SINCE,
  scopeOf,
} from "../../testing/hold-back-bench.ts";

const benchOfTest = useCommandLineBench();

const CANNOT_BE_READ = { kind: "of a later boros" };

describe("boros go", () => {
  const lifted = (scope: ScopeOfOrder, ordered: unknown) =>
    ({ kind: "lifted", order: orderStanding(scope, ordered) }) as const;

  it.each([
    [[], "the project shop", OF_SHOP, PAUSE, "the order to pause"],
    [["--all"], "the installation", OF_ALL, DRAIN, "the order to drain"],
    [[], "the project shop", OF_SHOP, CANNOT_BE_READ, "an order that this boros cannot read"],
  ])(
    "with %j lifts what held %s, and says that the work goes on",
    async (words, name, scope, ordered, order) => {
      const bench = benchOfTest();
      const done = await bench.carryOut(["go", ...words, ...bench.ofShop], {
        giveOrderToGoOn: async () => ({ ...lifted(scope, ordered), stillStanding: [] }),
      });
      expect(done).toEqual(ENDED_WELL);
      expect(bench.calls).toStrictEqual(
        bench.callsAroundApplication(
          ["giveOrderToGoOn", bench.app, scope],
          ...said(
            `lifted for ${name}, where it stood since ${SINCE}: ${order}`,
            `the work of ${name} goes on where it was`,
          ),
        ),
      );
    },
  );

  it("says the order of the installation that still holds the project, and the command that lifts it", async () => {
    const bench = benchOfTest();
    const stillStanding = [orderStanding(OF_ALL, DRAIN, "2026-12-30T10:00:00.000Z")];
    const done = await bench.carryOut(["go", ...bench.ofShop], {
      giveOrderToGoOn: async () => ({ ...lifted(OF_SHOP, PAUSE), stillStanding }),
    });
    expect(done).toEqual(ENDED_WELL);
    expect(bench.calls.filter(([part]) => part === "output")).toEqual(
      said(
        `lifted for the project shop, where it stood since ${SINCE}: the order to pause`,
        "still held for the installation since 2026-12-30T10:00:00.000Z: the order to drain, which boros go --all lifts",
      ),
    );
  });

  it("says each project that an order of its own still holds, once the one of the installation is lifted", async () => {
    const bench = benchOfTest();
    const stillStanding = [orderStanding(OF_SHOP, PAUSE), orderStanding(scopeOf(BLOG), DRAIN)];
    const done = await bench.carryOut(["go", "--all", ...bench.ofShop], {
      giveOrderToGoOn: async () => ({ ...lifted(OF_ALL, PAUSE), stillStanding }),
    });
    expect(done).toEqual(ENDED_WELL);
    expect(bench.calls.filter(([part]) => part === "output")).toEqual(
      said(
        `lifted for the installation, where it stood since ${SINCE}: the order to pause`,
        `still held for the project shop since ${SINCE}: the order to pause, which boros go --project <the file of the project shop> lifts`,
        `still held for the project blog since ${SINCE}: the order to drain, which boros go --project <the file of the project blog> lifts`,
        "the work of the other projects goes on where it was",
      ),
    );
  });

  it("with nothing to lift says so and ends well, also when another order holds the work", async () => {
    const bench = benchOfTest();
    const linesWith = async (stillStanding: OrderToHoldBack[], ...words: string[]) => {
      bench.calls.length = 0;
      const answer = { kind: "none_stood", stillStanding } as const;
      const done = await bench.carryOut(["go", ...words, ...bench.ofShop], {
        giveOrderToGoOn: async () => answer,
      });
      expect(done).toEqual(ENDED_WELL);
      return bench.calls.filter(([part]) => part === "output");
    };
    const nothing = "nothing to lift: no order to drain or to pause stands for";
    expect(await linesWith([])).toEqual(said(`${nothing} the project shop itself`));
    expect(await linesWith([orderStanding(OF_ALL, PAUSE)])).toEqual(
      said(
        `${nothing} the project shop itself`,
        `still held for the installation since ${SINCE}: the order to pause, which boros go --all lifts`,
      ),
    );
    expect(await linesWith([orderStanding(OF_SHOP, PAUSE)], "--all")).toEqual(
      said(
        `${nothing} the installation itself`,
        `still held for the project shop since ${SINCE}: the order to pause, which boros go --project <the file of the project shop> lifts`,
      ),
    );
  });
});

describe("the two orders and the way back, over one store", () => {
  it("are kept and lifted, each said as it stood", async () => {
    const bench = benchOfTest();
    await askFor(bench, SHOP, "books");
    const linesOf = async (...words: string[]) => {
      bench.calls.length = 0;
      expect(await bench.carryOut([...words, ...bench.ofShop])).toEqual(ENDED_WELL);
      return bench.calls.flatMap(([part, line]) => (part === "output" ? [String(line)] : []));
    };
    expect(await linesOf("drain")).toEqual([
      "the project shop is draining from now on: 0 streams going on, 1 waiting\n",
    ]);
    expect(await linesOf("pause", "--all")).toEqual([
      "the installation is paused from now on: runs and gates under way that were ended, with their work kept: 0\n",
    ]);
    const orders = [...(await readOrders(bench, OF_SHOP)), ...(await readOrders(bench, OF_ALL))];
    expect(orders).toMatchObject([DRAIN, PAUSE]);
    expect(await linesOf("go")).toEqual([
      expect.stringMatching(/^lifted for the project shop, where it stood since .*: the order to drain\n$/),
      expect.stringMatching(
        /^still held for the installation since .*: the order to pause, which boros go --all lifts\n$/,
      ),
    ]);
    expect((await linesOf("go", "--all")).at(-1)).toBe("the work of the installation goes on where it was\n");
  });
});
