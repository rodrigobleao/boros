import type { CommitId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  CLASH_IN_PRICES,
  clashOfTwoPrices,
  giveTwice,
  MANY_CHARS,
  ORDERS,
  readPlaceOfStream,
  wishOf,
} from "./joined-clash-orders.ts";
import { first, type MakeWorkspaces } from "./workspaces-under-test.ts";

export function describeHeadsThatWereJoined(name: string, make: MakeWorkspaces): void {
  describeUndoingOfJoinings(name, make);
  describeJoinedHeads(name, make);
}

function describeUndoingOfJoinings(name: string, make: MakeWorkspaces): void {
  describe.each(ORDERS)(
    `${name}, asked by $order, with no wish to join, for the commit that a joining was made from`,
    ({ give, giveAskingToJoin }) => {
      it("puts the branch and the folder back at that commit and answers the clash, and may then be asked to join again", async () => {
        const { under, verified, before } = await clashOfTwoPrices(make);
        const joined = await giveAskingToJoin(under, verified);
        await under.write(before.path, "loose.txt", "left by a gate\n");

        const { outcome, ...after } = await giveTwice(under, () => give(under, verified));
        expect(outcome).toStrictEqual(CLASH_IN_PRICES);
        expect(after).toEqual(before);
        expect(await giveAskingToJoin(under, verified)).toStrictEqual(joined);
      });

      it("rebases that commit when the trunk allows it by now", async () => {
        const { under, start, verified } = await clashOfTwoPrices(make);
        expect(await giveAskingToJoin(under, verified)).toMatchObject({ kind: "joined" });
        await under.moveTrunkBackTo(start);
        await under.workspaces.trunkHead(under.project);
        await under.moveTrunk("README.md", "A shop, with maps.\n");

        const { outcome, head, texts, trunk } = await giveTwice(under, () => give(under, verified));
        expect(outcome).toStrictEqual({ kind: "rebased", head, onto: trunk });
        expect(texts).toMatchObject({ "README.md": "A shop, with maps.\n", "prices.txt": "10\n25\n" });
      });

      it("says that the trunk holds that commit when it took it meanwhile", async () => {
        const { under, start, verified } = await clashOfTwoPrices(make);
        expect(await giveAskingToJoin(under, verified)).toMatchObject({ kind: "joined" });
        await under.moveTrunkBackTo(start);
        await under.workspaces.trunkHead(under.project);
        await under.moveTrunkBackTo(verified);

        expect(await give(under, verified)).toMatchObject({ commit: verified });
        expect(await give(under, verified)).toMatchObject({ commit: verified });
      });

      it("says that the trunk holds the joined head when it took that one, and takes nothing back", async () => {
        const { under, verified } = await clashOfTwoPrices(make);
        const joined = await giveAskingToJoin(under, verified);
        if (joined.kind !== "joined") throw new Error(`Nothing was joined: ${joined.kind}.`);
        await under.workspaces.offer(under.project, first, joined.head);
        await under.moveTrunkBackTo(joined.head);

        expect(await give(under, verified)).toMatchObject({ commit: joined.head });
        expect(await under.trunk()).toBe(joined.head);
      });
    },
  );

  describe(`${name}, putting the own commits of a stream that was joined on top of the trunk`, () => {
    it("takes the stream back first when the order names the commit that the joining was made from", async () => {
      const { under, verified, before } = await clashOfTwoPrices(make);
      const { workspaces, project } = under;
      const wish = wishOf(MANY_CHARS);
      const joined = await workspaces.putOnTopOfTrunk(project, first, verified, wish);
      expect(joined).toMatchObject({ kind: "joined" });

      const { outcome, ...after } = await giveTwice(under, () =>
        workspaces.putOwnCommitsOnTopOf(project, first, verified, { kind: "trunk" }),
      );
      expect(outcome).toStrictEqual(CLASH_IN_PRICES);
      expect(after).toEqual(before);
    });
  });
}

function describeJoinedHeads(name: string, make: MakeWorkspaces): void {
  describe.each(ORDERS)(
    `${name}, asked by $order for a head that was joined`,
    ({ order, give, giveAskingToJoin }) => {
      it("treats it as any other commit: it is rebased when the trunk moved on, and may enter", async () => {
        const { under, verified } = await clashOfTwoPrices(make);
        await giveAskingToJoin(under, verified);
        const { head: joined } = await readPlaceOfStream(under, first);
        await under.moveTrunk("README.md", "A shop, with maps.\n");

        const { outcome, head, texts, trunk } = await giveTwice(under, () => give(under, joined));
        expect(outcome).toStrictEqual({ kind: "rebased", head, onto: trunk });
        expect(texts).toMatchObject({ "README.md": "A shop, with maps.\n", "prices.txt": "12\n25\n" });
        const entered = order === "integrate" ? { kind: "merged", commit: head } : { kind: "on_top" };
        expect(await giveAskingToJoin(under, head)).toStrictEqual(entered);
      });

      it("joins a later clash of it again, and is taken back one joining at a time", async () => {
        const { under, verified, before } = await clashOfTwoPrices(make);
        await giveAskingToJoin(under, verified);
        const once = await readPlaceOfStream(under, first);
        await under.moveTrunk("prices.txt", "14\n20\n");
        expect(await give(under, once.head)).toStrictEqual(CLASH_IN_PRICES);

        const twice = await giveTwice(under, () => giveAskingToJoin(under, once.head));
        const files = { count: 1, paths: ["prices.txt"] };
        const { head, trunk } = twice;
        expect(twice.outcome).toStrictEqual({ kind: "joined", head, from: once.head, onto: trunk, files });
        expect(twice.texts).toEqual({ ...before.texts, "prices.txt": "14\n25\n" });

        const backOnce = await giveTwice(under, () => give(under, once.head));
        expect(backOnce).toMatchObject({ outcome: CLASH_IN_PRICES, head: once.head, texts: once.texts });
        const back = await giveTwice(under, () => give(under, verified));
        expect(back).toMatchObject({ outcome: CLASH_IN_PRICES, head: verified, texts: before.texts });
      });
    },
  );

  describe(`${name}, letting a head that was joined into the trunk`, () => {
    it("owes a round of its files like any other, and never lets it in by the commit that it was made from", async () => {
      const { under, verified } = await clashOfTwoPrices(make);
      const { workspaces, project } = under;
      const owed = { kind: "round_owed" } as const;
      const enter = (commit: CommitId) =>
        workspaces.integrate(project, first, commit, owed, wishOf(MANY_CHARS));
      const { outcome, head } = await giveTwice(under, () => enter(verified));
      expect(outcome).toMatchObject({ kind: "joined", head });
      await workspaces.keepFilesPassedByRemoteChecks(project, first, head);

      expect(await enter(verified)).toStrictEqual(outcome);
      expect(await under.trunk()).not.toBe(head);
      expect(await enter(head)).toStrictEqual({ kind: "merged", commit: head });
      expect(await under.trunk()).toBe(head);
    });
  });
}
