import { describe, expect, it } from "vitest";
import {
  CLASH_IN_PRICES,
  clashOfTwoPrices,
  giveTwice,
  ORDERS,
  readPlaceOfStream,
  TWO_PRICES,
} from "./joined-clash-orders.ts";
import { describeHeadsThatWereJoined } from "./joined-heads-contract.ts";
import { describeReadingJoinedPlaces } from "./joined-places-contract.ts";
import { first, type MakeWorkspaces, sealed, second } from "./workspaces-under-test.ts";

const CHARS_OF_TWO_PRICES_JOINED = 24;

export function describeJoiningClashes(name: string, make: MakeWorkspaces): void {
  describe.each(ORDERS)(`${name}, asked by $order to join a clash`, ({ give, giveAskingToJoin }) => {
    it("moves the branch and the folder to the joined commits, and says from which commit, onto which and in how many files", async () => {
      const { under, verified, before } = await clashOfTwoPrices(make);
      await under.write(before.path, "loose.txt", "left by a gate\n");

      const { outcome, head, texts } = await giveTwice(under, () => giveAskingToJoin(under, verified));
      const files = { count: 1, paths: ["prices.txt"] };
      expect(outcome).toStrictEqual({ kind: "joined", head, from: verified, onto: before.trunk, files });
      expect(head).not.toBe(verified);
      expect(texts).toEqual({ ...before.texts, "prices.txt": "12\n25\n" });
      expect(await under.workspaces.trunkCommitUnder(under.project, first)).toBe(before.trunk);
      const { paths } = await under.workspaces.changes(under.project, first, head);
      expect(paths).toEqual(["model.txt", "prices.txt"]);
    });

    it("gives the same answer once the trunk moved on, and leaves the stream where it was joined", async () => {
      const { under, verified } = await clashOfTwoPrices(make);
      const { outcome, head, texts } = await giveTwice(under, () => giveAskingToJoin(under, verified));
      await under.moveTrunk("prices.txt", "14\n21\n");

      const again = await giveTwice(under, () => giveAskingToJoin(under, verified));
      expect(again.outcome).toStrictEqual(outcome);
      expect(again).toMatchObject({ head, texts });
    });

    it("joins every file that clashed, in every commit, with the lines of the trunk first where both added some", async () => {
      const under = await make(TWO_PRICES);
      await sealed(under, first, { "prices.txt": "10\n20\n30\n" }, 1);
      const verified = await sealed(under, first, { "README.md": "A shop.\nBooks.\n" }, 2);
      await under.moveTrunk("prices.txt", "10\n20\n40\n");
      await under.moveTrunk("README.md", "A shop.\nMaps.\n");

      const { outcome, texts } = await giveTwice(under, () => giveAskingToJoin(under, verified));
      expect(outcome).toMatchObject({
        kind: "joined",
        files: { count: 2, paths: ["README.md", "prices.txt"] },
      });
      expect(texts).toMatchObject({
        "README.md": "A shop.\nMaps.\nBooks.\n",
        "prices.txt": "10\n20\n40\n30\n",
      });
    });

    it.each([
      { clash: "on one line", ours: { "prices.txt": "11\n20\n" }, trunk: { "prices.txt": "12\n20\n" } },
      {
        clash: "that could be joined in one file and not in another",
        ours: { "prices.txt": "10\n25\n", "README.md": "Books.\n" },
        trunk: { "prices.txt": "12\n20\n", "README.md": "Maps.\n" },
      },
      { clash: "in a file that both created", ours: { "notes.txt": "a\n" }, trunk: { "notes.txt": "b\n" } },
      {
        clash: "in a file that is no text",
        ours: { "prices.txt": "10\n\0\n" },
        trunk: { "prices.txt": "12\n20\n" },
      },
    ])(
      "answers a clash $clash as when it is not asked so, and leaves everything as it was",
      async (sides) => {
        const under = await make(TWO_PRICES);
        const verified = await sealed(under, first, sides.ours);
        for (const [path, text] of Object.entries(sides.trunk)) await under.moveTrunk(path, text);
        const before = await readPlaceOfStream(under, first);

        const { outcome, ...after } = await giveTwice(under, () => giveAskingToJoin(under, verified));
        expect(outcome).toMatchObject({ kind: "conflict" });
        expect(outcome).toStrictEqual(await give(under, verified));
        expect(after).toEqual(before);
      },
    );

    it("joins nothing in a file that the stream removed, or that the project names in `generated`", async () => {
      const under = await make(TWO_PRICES);
      const { path } = await under.workspaces.prepare(under.project, first);
      await under.remove(path, "prices.txt");
      const removing = await sealed(under, first, {});
      await under.moveTrunk("prices.txt", "12\n20\n");
      expect(await giveAskingToJoin(under, removing)).toStrictEqual(CLASH_IN_PRICES);

      const other = await clashOfTwoPrices(make);
      const project = { ...other.under.project, generated: ["prices.txt"] };
      const naming = { ...other.under, project };
      expect(await giveAskingToJoin(naming, other.verified)).toStrictEqual(CLASH_IN_PRICES);
      expect(await readPlaceOfStream(other.under, first)).toEqual(other.before);
    });

    it("answers the clash when the joined places are longer than allowed by one character, and joins them at the limit", async () => {
      const { under, verified, before } = await clashOfTwoPrices(make);
      const tooFew = CHARS_OF_TWO_PRICES_JOINED - 1;
      const { outcome, ...after } = await giveTwice(under, () => giveAskingToJoin(under, verified, tooFew));
      expect(outcome).toStrictEqual(CLASH_IN_PRICES);
      expect(after).toEqual(before);

      const atLimit = await giveAskingToJoin(under, verified, CHARS_OF_TWO_PRICES_JOINED);
      expect(atLimit).toMatchObject({ kind: "joined" });
    });

    it("answers the clash of a step that a later one took back, where no file is left to read", async () => {
      const under = await make(TWO_PRICES);
      await sealed(under, first, { "prices.txt": "10\n25\n", "model.txt": "a book\n" }, 1);
      const verified = await sealed(under, first, { "prices.txt": "10\n20\n" }, 2);
      await under.moveTrunk("prices.txt", "12\n20\n");

      const { outcome, head } = await giveTwice(under, () => giveAskingToJoin(under, verified));
      expect(outcome).toStrictEqual(CLASH_IN_PRICES);
      expect(head).toBe(verified);
    });

    it("joins no clash of a stream that stands on another, until the trunk holds the commit under it", async () => {
      const under = await make(TWO_PRICES);
      const { workspaces, project } = under;
      const start = await workspaces.trunkHead(project);
      const other = await sealed(under, second, { "notes.txt": "one\n" });
      const own = await sealed(under, first, { "prices.txt": "10\n25\n" });
      await workspaces.putOwnCommitsOnTopOf(project, first, own, { kind: "commit", commit: other });
      await under.moveTrunk("prices.txt", "12\n20\n");
      const before = await readPlaceOfStream(under, first);
      for (const _time of ["first", "second"]) {
        await expect(giveAskingToJoin(under, before.head)).rejects.toThrow(
          `The stream ${first} stands on the commit ${other} of another stream`,
        );
        expect(await readPlaceOfStream(under, first)).toEqual(before);
      }

      await under.moveTrunkBackTo(start);
      await workspaces.trunkHead(project);
      await workspaces.integrate(project, second, other);
      await under.moveTrunk("prices.txt", "12\n20\n");
      const { outcome, head, texts } = await giveTwice(under, () => giveAskingToJoin(under, before.head));
      expect(outcome).toMatchObject({ kind: "joined", head, from: before.head, onto: await under.trunk() });
      expect(texts).toMatchObject({ "notes.txt": "one\n" });
    });

    it("joins nothing that does not clash: the stream is rebased as ever", async () => {
      const under = await make(TWO_PRICES);
      const verified = await sealed(under, first, { "model.txt": "a book\n" });
      await under.moveTrunk("prices.txt", "12\n20\n");

      const { outcome, head, trunk } = await giveTwice(under, () => giveAskingToJoin(under, verified));
      expect(outcome).toStrictEqual({ kind: "rebased", head, onto: trunk });
    });
  });

  describeHeadsThatWereJoined(name, make);
  describeReadingJoinedPlaces(name, make);
}
