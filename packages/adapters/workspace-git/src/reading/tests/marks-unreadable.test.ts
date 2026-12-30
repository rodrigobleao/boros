import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type StreamId, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { createRepository } from "../../testing/index.ts";
import { whileShut } from "../../testing/shut-paths.ts";

const root = mkdtempSync(join(tmpdir(), "boros-marks-unreadable-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const label = { ask: 1, step: 0, attempt: 1, title: "Change the prices" };

let cases = 0;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let shop: string;
let marked: string;
let record: string;

async function sealPrices(stream: StreamId, prices: string) {
  const { path } = await workspaces.reopen(project, stream);
  writeFileSync(join(path, "shop", "prices.txt"), prices);
  return workspaces.seal(project, stream, label);
}

beforeEach(async () => {
  const folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "shop/prices.txt": "10\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
  await sealPrices(second, "8\n");
  await workspaces.integrate(project, first, await sealPrices(first, "12\n"));
  shop = join((await workspaces.replant(project, second)).path, "shop");
  marked = join(shop, "prices.txt");
  record = join(repository, "worktrees", second, "boros-marked.json");
});

describe("the marks of a file that clashed", () => {
  it.each([
    ["the file", "open", () => marked],
    ["the folder of the file", "lstat", () => shop],
    ["the record of the replanting", "open", () => record],
  ])("fail the order while %s cannot be read, and are told after", async (_name, syscall, shut) => {
    await whileShut(shut(), async () => {
      const failure = { code: "EACCES", syscall };
      await expect(workspaces.marksLeft(project, second)).rejects.toMatchObject(failure);
    });
    expect(await workspaces.marksLeft(project, second)).toMatchObject([
      { path: "shop/prices.txt", line: 1 },
      { path: "shop/prices.txt", line: 5 },
    ]);
  });

  it("are none when the folder of the file became a file", async () => {
    rmSync(shop, { recursive: true });
    writeFileSync(shop, "closed\n");
    expect(await workspaces.marksLeft(project, second)).toEqual([]);
  });

  it("are none when the file became a folder", async () => {
    rmSync(marked);
    mkdirSync(marked);
    expect(await workspaces.marksLeft(project, second)).toEqual([]);
  });
});

describe("a stream whose record of a replanting cannot be read", () => {
  it("is not replanted over the work of a run, which is found once the record can be read", async () => {
    writeFileSync(marked, "9\n");
    await whileShut(record, async () => {
      const failure = { code: "EACCES", syscall: "open" };
      await expect(workspaces.reopen(project, second)).rejects.toMatchObject(failure);
    });
    expect(readFileSync(marked, "utf8")).toBe("9\n");

    await workspaces.reopen(project, second);
    expect(readFileSync(marked, "utf8")).toBe("9\n");
  });
});
