import { MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type CheckOnTrunk, CheckOnTrunkSchema } from "../merge/check-on-trunk.ts";
import type { Awaitable, WorkStore } from "../ports.ts";

const SHOP_OF_ACME = { organization: "acme", project: "shop" };
const BLOG_OF_ACME = { organization: "acme", project: "blog" };
const SHOP_OF_RIVAL = { organization: "rival", project: "shop" };
const TRUNK = "a".repeat(40);
const NEWER_TRUNK = "b".repeat(40);

const asked = { trunk: TRUNK, gate: "verify", timesAsked: 1, waiting: ["effect-1"], returned: ["effect-0"] };

const redCheck = (changed: object = {}): CheckOnTrunk =>
  CheckOnTrunkSchema.parse({
    kind: "red",
    ...SHOP_OF_ACME,
    ...asked,
    foundAt: 5,
    askedAt: 7,
    printed: "1 failed",
    ...changed,
  });
const passedCheck = (changed: object = {}): CheckOnTrunk =>
  CheckOnTrunkSchema.parse({ kind: "passed", ...SHOP_OF_ACME, ...asked, ...changed });

const keepChecks = (store: WorkStore, ...checks: CheckOnTrunk[]) =>
  store.transaction(async (tx) => {
    for (const check of checks) await tx.keepCheckOnTrunk(check);
  });
const checksIn = (store: WorkStore, origin = redCheck()) =>
  store.transaction((tx) => tx.checksOnTrunkOf(origin));

export function describeChecksOnTrunk(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, as the record of what the checks said of the trunk by itself`, () => {
    it("gives the checks of a project in the order they were first kept, and only those, also after a process starts again", async () => {
      const store = await open();
      expect(await checksIn(store)).toEqual([]);
      const ofShop = [
        redCheck({ told: { streams: ["books"], detail: "2 failed" } }),
        passedCheck({ gate: "static", told: { streams: ["books", "maps"], detail: "" } }),
        redCheck({ trunk: NEWER_TRUNK }),
      ];
      await keepChecks(store, ...ofShop);
      const [ofBlog, ofRival] = [redCheck(BLOG_OF_ACME), redCheck(SHOP_OF_RIVAL)];
      await keepChecks(store, ofBlog, ofRival);

      expect(await checksIn(store)).toEqual(ofShop);
      expect(await checksIn(store, ofBlog)).toEqual([ofBlog]);
      const restarted = await again(store);
      expect(await checksIn(restarted)).toEqual(ofShop);
      expect(await checksIn(restarted, ofRival)).toEqual([ofRival]);
      await restarted.close();
    });

    it("keeps one record of a check on a commit of the trunk, the last one, in the place of the first, the same when kept twice", async () => {
      const store = await open();
      const other = redCheck({ gate: "static" });
      await keepChecks(store, redCheck(), other, redCheck(BLOG_OF_ACME));
      const passed = passedCheck({
        timesAsked: 2,
        waiting: ["effect-2"],
        returned: ["effect-0", "effect-1"],
      });
      await keepChecks(store, passed);
      await keepChecks(store, passed);
      expect(await checksIn(store)).toEqual([passed, other]);
      expect(await checksIn(store, redCheck(BLOG_OF_ACME))).toEqual([redCheck(BLOG_OF_ACME)]);
      await store.close();
    });

    it("keeps nothing of a transaction that fails halfway", async () => {
      const store = await open();
      const cut = new Error("The process died.");
      const failing = store.transaction(async (tx) => {
        await tx.keepCheckOnTrunk(redCheck());
        throw cut;
      });
      await expect(failing).rejects.toThrow(cut);
      expect(await checksIn(store)).toEqual([]);
      await store.close();
    });

    it("leaves out a check that cannot be read, until it is kept again", async () => {
      const store = await open();
      const spoiled = [
        { ...redCheck(), printed: "x".repeat(MAX_GATE_DETAIL_CHARS + 1) },
        { ...redCheck({ trunk: NEWER_TRUNK }), timesAsked: 0 },
        { ...redCheck({ gate: "mutation" }), timesAsked: 1.5 },
      ];
      await keepChecks(store, ...spoiled, passedCheck({ gate: "static" }));
      expect(await checksIn(store)).toEqual([passedCheck({ gate: "static" })]);
      await keepChecks(store, redCheck());
      expect(await checksIn(store)).toEqual([redCheck(), passedCheck({ gate: "static" })]);
      await store.close();
    });
  });
}
