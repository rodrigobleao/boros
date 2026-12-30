import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../git-workspaces.ts";
import { gitOutput } from "../shared/git.ts";
import { createRepository } from "../testing/index.ts";
import { askInOwnTemporaryFolder } from "../testing/temporary-folder.ts";

const root = mkdtempSync(join(tmpdir(), "boros-settled-clash-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const other = StreamIdSchema.parse("stream-2");
const ENOUGH_CHARS = 10_000;
const PRICES = Array.from({ length: 30 }, (_, line) => `price ${line}`);

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, {
    "README.md": "A shop.\n",
    "prices.txt": pricesWith({}),
  });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

function pricesWith(changed: Readonly<Record<number, string>>): string {
  return PRICES.map((price, line) => `${changed[line] ?? price}\n`).join("");
}

async function sealWork(worked: typeof stream, work: (path: string) => void, step = 0, ask = step + 1) {
  const { path } = await workspaces.reopen(project, worked);
  work(path);
  return workspaces.seal(project, worked, { ask, step, attempt: 1, title: `Do the step ${step}` });
}

const writing = (files: Readonly<Record<string, string>>) => (path: string) => {
  for (const [file, content] of Object.entries(files)) writeFileSync(join(path, file), content);
};

async function enterTrunk(files: Readonly<Record<string, string>>): Promise<void> {
  const commit = await sealWork(other, writing(files));
  expect(await workspaces.integrate(project, other, commit)).toEqual({ kind: "merged", commit });
}

const compare = (approved: CommitId, present: CommitId, maxChars = ENOUGH_CHARS) =>
  workspaces.compareWithApprovedChange(project, { approved, present, maxChars });

const namesInRepository = () => gitOutput(project.repository, ["for-each-ref"]);

describe("a change whose clash was settled, compared with the approved one", () => {
  it("holds the settled lines and nothing of what the trunk took in the same file, above and below, or in another", async () => {
    await sealWork(stream, writing({ "prices.txt": pricesWith({ 15: "price cut" }) }));
    const approved = await sealWork(stream, writing({ "notes.txt": "cheaper\n" }), 1);
    await workspaces.clearAndKeepReviewed(project, stream, approved);
    await enterTrunk({
      "prices.txt": `a new first line\n${pricesWith({ 15: "price raised", 28: "of the trunk" })}`,
      "README.md": "A shop, with maps.\n",
    });
    expect(await workspaces.integrate(project, stream, approved)).toMatchObject({ kind: "conflict" });
    await workspaces.replant(project, stream);
    const settled = `a new first line\n${pricesWith({ 15: "price settled", 28: "of the trunk" })}`;
    const present = await sealWork(stream, writing({ "prices.txt": settled }), 1, 3);
    const before = await namesInRepository();
    const { path } = await workspaces.locate(project, stream);

    const { answer, left } = await askInOwnTemporaryFolder(folder, () => compare(approved, present));
    expect(answer).toEqual({
      kind: "different",
      files: [
        {
          path: "prices.txt",
          lines: [
            { side: "approved", change: "removed", text: "price 15" },
            { side: "approved", change: "added", text: "price cut" },
            { side: "present", change: "removed", text: "price raised" },
            { side: "present", change: "added", text: "price settled" },
          ],
          hasLinesLeftOut: false,
          differsBesideLines: false,
        },
      ],
      isCut: false,
    });
    expect(left).toEqual([]);
    expect(await namesInRepository()).toBe(before);
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("");
    expect(await compare(approved, present)).toEqual(answer);
  });

  it("is the same when only the numbers of its lines moved", async () => {
    const approved = await sealWork(stream, writing({ "prices.txt": pricesWith({ 15: "price cut" }) }));
    await enterTrunk({ "prices.txt": `a new first line\n${pricesWith({ 28: "of the trunk" })}` });
    const outcome = await workspaces.integrate(project, stream, approved);
    if (outcome.kind !== "rebased") throw new Error(`The stream was not rebased: ${outcome.kind}.`);

    expect(outcome.head).not.toBe(approved);
    expect(await compare(approved, outcome.head)).toEqual({ kind: "same" });
  });
});
