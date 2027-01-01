import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EffectIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { commitAt } from "../testing/index.ts";
import {
  first,
  ON_TRUNK,
  onCommit,
  openShopOfStreams,
  type ShopOfStreams,
  second,
  TRUNK,
  third,
} from "../testing/shop-of-streams.ts";

vi.setConfig({ testTimeout: 60_000 });

const root = mkdtempSync(join(tmpdir(), "boros-own-change-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const PATCH_OF_LAST_BOOK = [
  "--- a/catalogue.txt",
  "+++ b/catalogue.txt",
  "-the last book",
  "+the last book, signed",
];

let cases = 0;
let rounds = 0;
let shop: ShopOfStreams;

beforeEach(async () => {
  shop = await openShopOfStreams(join(root, `case-${++cases}`));
});

function catalogueWith(opening: string, ending: string): string {
  return `${opening}a map\na globe\nan atlas\n${ending}\n`;
}

async function readWhatNewRoundIsTold() {
  const { workspaces, project } = shop;
  const round = EffectIdSchema.parse(`round-${++rounds}`);
  const { commit, patch } = await workspaces.candidate(project, second, round);
  const lines = readFileSync(patch, "utf8").split("\n");
  return {
    patch: lines.filter((line) => /^[+-]/.test(line)),
    added: await workspaces.added(project, second, commit),
  };
}

function signedAtLine(line: number) {
  const file = { kind: "named", path: "catalogue.txt" };
  return { patch: PATCH_OF_LAST_BOOK, added: [{ file, line, text: "the last book, signed" }] };
}

describe("what the gates are told of a stream on another that changed other lines of the same file", () => {
  it("is its own line alone, numbered as the file is with the other under it, wherever it is put", async () => {
    const other = await shop.sealStep(first, {
      "catalogue.txt": catalogueWith("the first book\na second one\n", "the last book"),
    });
    const verified = await shop.sealStep(second, {
      "catalogue.txt": catalogueWith("the first book\n", "the last book, signed"),
    });
    const last = await shop.sealStep(third, { "catalogue.txt": catalogueWith("", "the last book") });
    expect(await readWhatNewRoundIsTold()).toEqual(signedAtLine(5));

    await shop.putSecond(verified, onCommit(other));
    expect(await readWhatNewRoundIsTold()).toEqual(signedAtLine(6));
    await shop.putSecond(await shop.headOfSecond(), onCommit(last));
    expect(await readWhatNewRoundIsTold()).toEqual(signedAtLine(4));
    await shop.putSecond(await shop.headOfSecond(), ON_TRUNK);
    expect(await readWhatNewRoundIsTold()).toEqual(signedAtLine(5));
  });

  it("is the same once the other entered, and when the trunk was moved back behind it after", async () => {
    const start = await commitAt(shop.project.repository, TRUNK);
    const other = await shop.sealStep(first, {
      "catalogue.txt": catalogueWith("the first book\na second one\n", "the last book"),
    });
    const verified = await shop.sealStep(second, {
      "catalogue.txt": catalogueWith("the first book\n", "the last book, signed"),
    });
    await shop.putSecond(verified, onCommit(other));
    await shop.workspaces.integrate(shop.project, first, other);
    expect(await readWhatNewRoundIsTold()).toEqual(signedAtLine(6));

    await shop.git(["update-ref", TRUNK, start]);
    expect(await readWhatNewRoundIsTold()).toEqual(signedAtLine(6));
  });
});
