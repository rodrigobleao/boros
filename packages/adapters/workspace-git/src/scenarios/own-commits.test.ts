import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { commitAt, createRemote, fileAt, subjectsOf } from "../testing/index.ts";
import {
  BRANCH_OF_SECOND,
  first,
  HEADS_OF_SECOND,
  ON_TRUNK,
  onCommit,
  openShopOfStreams,
  type ShopOfStreams,
  second,
  TRUNK,
  third,
} from "../testing/shop-of-streams.ts";

vi.setConfig({ testTimeout: 60_000 });

const root = mkdtempSync(join(tmpdir(), "boros-own-commits-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let cases = 0;
let shop: ShopOfStreams;

beforeEach(async () => {
  shop = await openShopOfStreams(join(root, `case-${++cases}`));
});

describe("the own commits of a stream, made again by git", () => {
  it("merges by the attributes of its own commits, wherever it was before", async () => {
    const other = await shop.sealStep(first, { ".gitattributes": undefined });
    const verified = await shop.sealStep(second, { "prices.txt": "8\n" });
    const last = await shop.sealStep(third, { "prices.txt": "12\n" });
    await shop.putSecond(verified, onCommit(last));
    const straight = await shop.headOfSecond();
    expect(await fileAt(shop.project.repository, straight, "prices.txt")).toBe("12\n8");

    await shop.putSecond(straight, onCommit(other));
    expect(await shop.headOfSecond()).not.toBe(straight);
    expect(await shop.putSecond(straight, onCommit(last))).toStrictEqual({ kind: "on_top" });
  });

  it("names only the files of its own commits in a clash with a stream that left the trunk earlier", async () => {
    const other = await shop.sealStep(first, { "README.md": "Books.\n", "notes.txt": "two\n" });
    const entered = await shop.sealStep(third, { "README.md": "Maps.\n" });
    await shop.workspaces.integrate(shop.project, third, entered);
    const verified = await shop.sealStep(second, { "notes.txt": "three\n" });

    expect(await shop.putSecond(verified, onCommit(other))).toStrictEqual({
      kind: "conflict",
      clashing: { count: 1, paths: ["notes.txt"] },
    });
    expect(await shop.headOfSecond()).toBe(verified);
  });

  it("names the files of the commit that clashed when its whole work does not clash", async () => {
    const other = await shop.sealStep(first, { "notes.txt": "two\n" });
    await shop.sealStep(second, { "notes.txt": "three\n" });
    const verified = await shop.sealStep(second, { "notes.txt": "one\n", "model.txt": "a book\n" }, 1);

    expect(await shop.putSecond(verified, onCommit(other))).toStrictEqual({
      kind: "conflict",
      clashing: { count: 1, paths: ["notes.txt"] },
    });
    expect(await shop.headOfSecond()).toBe(verified);
  });

  it("is at the commit under it when that holds all of its work, and is taken back from there", async () => {
    const other = await shop.sealStep(first, { "model.txt": "a book\n" });
    const verified = await shop.sealStep(second, { "model.txt": "a book\n" });
    const held = { kind: "rebased", head: other, onto: other };

    expect(await shop.putSecond(verified, onCommit(other))).toStrictEqual(held);
    expect(await shop.putSecond(verified, onCommit(other))).toStrictEqual(held);
    expect(await shop.takeSecondBack()).toBe(verified);
  });

  it("refuses a commit added on top of another stream in words that name where its own commits were", async () => {
    const { other, verified } = await shop.putSecondOnFirst();
    const added = await shop.sealStep(second, { "notes.txt": "two\n" }, 1);

    await expect(shop.takeSecondBack()).rejects.toThrow(
      new Error(
        `The branch boros/${second} is at ${added}, which boros did not make, on top of the commit ${other} of another stream that is not in the trunk. Its own commits cannot be told there, and it was left as it is: they were at ${verified} before.`,
      ),
    );
    expect(await shop.headOfSecond()).toBe(added);
  });

  it("are still its own when the trunk is moved back behind the stream that was under it", async () => {
    const { other, verified, last, placed } = await shop.putSecondOnFirst();
    const start = await commitAt(shop.project.repository, TRUNK);
    await shop.workspaces.integrate(shop.project, first, other);
    await shop.git(["update-ref", TRUNK, start]);

    await shop.putSecond(placed, onCommit(last));
    expect(await subjectsOf(shop.project.repository, `${last}..${BRANCH_OF_SECOND}`)).toEqual([
      "Do the step 0",
    ]);
    expect(await shop.takeSecondBack()).toBe(verified);
  });

  it("are still its own when it went on from there and the trunk is moved back after", async () => {
    const { other, last, placed } = await shop.putSecondOnFirst();
    const start = await commitAt(shop.project.repository, TRUNK);
    await shop.workspaces.integrate(shop.project, first, other);
    await shop.putSecond(placed, onCommit(last));
    await shop.git(["update-ref", TRUNK, start]);

    await shop.putSecond(await shop.headOfSecond(), ON_TRUNK);
    const files = await shop.git(["diff", "--name-only", TRUNK, BRANCH_OF_SECOND]);
    expect(files).toBe("endpoint.txt");
  });
});

describe("the own commits of a stream whose trunk the remote does not hold yet", () => {
  it("are put on another stream and taken back with nothing sent to the remote", async () => {
    const { project, workspaces, folder } = shop;
    const verified = await shop.sealStep(second, { "endpoint.txt": "GET /books\n" });
    const last = await shop.sealStep(third, { "prices.txt": "12\n" });
    const remote = await createRemote(folder, project.repository);
    const start = await commitAt(remote, TRUNK);
    const entered = await shop.sealStep(first, { "model.txt": "a book\n" });
    await workspaces.integrate(project, first, entered);
    const kept = ProjectConfigSchema.parse({ ...project, remote: { url: remote } });

    await workspaces.putOwnCommitsOnTopOf(kept, second, verified, onCommit(last));
    expect(await workspaces.takeBackToOwnCommits(kept, second)).toBe(verified);
    expect(await commitAt(remote, TRUNK)).toBe(start);
    expect(await commitAt(project.repository, TRUNK)).toBe(entered);
  });
});

describe("the name under which the heads of a stream are kept", () => {
  const readHeads = () => shop.git(["for-each-ref", "--format=%(contents)", HEADS_OF_SECOND]);

  it("keeps every head of the stream within reach of its name, each once", async () => {
    const { other, verified, last, placed } = await shop.putSecondOnFirst();
    await shop.putSecond(placed, onCommit(last));
    const moved = await shop.headOfSecond();
    await shop.putSecond(moved, onCommit(other));

    const parents = await shop.git(["rev-parse", `${HEADS_OF_SECOND}^@`]);
    expect(parents.split("\n").sort()).toEqual([verified, moved, placed].sort());
    await shop.takeSecondBack();
    const heads = [{ head: verified }, { head: moved }, { head: placed }];
    expect(await readHeads()).toBe(`The heads of the work of boros/${second}\n\n${JSON.stringify(heads)}`);
  });

  it("is not there for a stream that no order moved, and is given back once the stream is in the trunk", async () => {
    const verified = await shop.sealStep(second, { "endpoint.txt": "GET /books\n" });
    expect(await shop.putSecond(verified, ON_TRUNK)).toStrictEqual({ kind: "on_top" });
    await shop.takeSecondBack();
    expect(await readHeads()).toBe("");

    const other = await shop.sealStep(first, { "model.txt": "a book\n" });
    await shop.putSecond(verified, onCommit(other));
    expect(await readHeads()).not.toBe("");
    await shop.workspaces.integrate(shop.project, first, other);
    const head = await shop.headOfSecond();
    expect(await shop.workspaces.integrate(shop.project, second, head)).toEqual({
      kind: "merged",
      commit: head,
    });
    expect(await readHeads()).toBe("");
  });
});
