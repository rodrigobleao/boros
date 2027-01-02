import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commitAt, subjectsOf, watchingGit } from "../testing/index.ts";
import { letIn, ORDERS_INTO_TRUNK, sayRefused } from "../testing/orders-into-trunk.ts";
import {
  BRANCH_OF_SECOND,
  onCommit,
  openShopOfStreams,
  type ShopOfStreams,
  second,
  TRUNK,
  third,
} from "../testing/shop-of-streams.ts";

vi.setConfig({ testTimeout: 60_000 });

const root = mkdtempSync(join(tmpdir(), "boros-stream-on-another-cut-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const BRANCH_MOVED = `*"update-ref ${BRANCH_OF_SECOND} "*`;

let cases = 0;
let shop: ShopOfStreams;
let unwatch = () => {};

beforeEach(async () => {
  shop = await openShopOfStreams(join(root, `case-${++cases}`));
});

afterEach(() => {
  unwatch();
  unwatch = () => {};
});

describe("a boros that dies while a stream is put on another or taken back", () => {
  async function dieAround(when: string, order: () => Promise<unknown>): Promise<void> {
    const dead = join(shop.folder, "dead");
    const dying = `case "$*" in ${BRANCH_MOVED}) touch '${dead}' ;; esac`;
    const everyCallOfTheDead = `[ ! -e '${dead}' ] || exit 128`;
    unwatch = watchingGit(
      join(shop.folder, "watching"),
      when === "before"
        ? { before: `${dying}\n${everyCallOfTheDead}` }
        : { before: everyCallOfTheDead, after: dying },
    );
    await expect(order()).rejects.toThrow();
    unwatch();
  }

  const DEATHS = [
    { when: "before", move: "put on another", standsOnOther: false },
    { when: "after", move: "put on another", standsOnOther: true },
    { when: "before", move: "taken back", standsOnOther: true },
    { when: "after", move: "taken back", standsOnOther: false },
  ];

  const ordersAfterDeath = DEATHS.flatMap((death) =>
    ORDERS_INTO_TRUNK.map((given) => ({ ...death, ...given })),
  );

  it.each(ordersAfterDeath)(
    "right $when it is $move is followed by one that knows where it stands, by the order $order",
    async ({ when, move, standsOnOther, give }) => {
      const other = await shop.sealStep(third, { "model.txt": "a book\n" });
      const own = await shop.sealStep(second, { "endpoint.txt": "GET /books\n" });
      const putOnOther = () => shop.putSecond(own, onCommit(other));
      if (move === "taken back") await putOnOther();
      await dieAround(when, move === "taken back" ? () => shop.takeSecondBack() : putOnOther);
      const head = await shop.headOfSecond();
      const start = await commitAt(shop.project.repository, TRUNK);
      const changed = ["commit-tree", `${start}^{tree}`, "-p", start, "-m", "Change it elsewhere"];
      const moved = await shop.git(changed);
      await shop.git(["update-ref", TRUNK, moved]);

      const order = give(shop.nextBoros(), shop.project, second, head);
      if (standsOnOther) {
        await expect(order).rejects.toThrow(sayRefused(second, other));
        expect(await shop.headOfSecond()).toBe(head);
        expect(head).not.toBe(own);
        return;
      }
      expect(head).toBe(own);
      const outcome = await order;
      const rebased = await shop.headOfSecond();
      expect(outcome).toStrictEqual({ kind: "rebased", head: rebased, onto: moved });
      const subjects = ["Do the step 0", "Change it elsewhere", "Start the project"];
      expect(await subjectsOf(shop.project.repository, rebased)).toEqual(subjects);
      const merged = { kind: "merged", commit: rebased };
      expect(await letIn(shop.nextBoros(), shop.project, second, rebased)).toStrictEqual(merged);
    },
  );
});
