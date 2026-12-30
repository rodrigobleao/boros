import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { assess, RiskSchema } from "@boros/kernel/testing";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { createRepository } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-git-changes-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const label = { ask: 1, step: 0, attempt: 1, title: "Add the book model" };

let cases = 0;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  const folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n", "prices.txt": "10\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

/** Prepares the workspace of a stream, writes a file in it and seals the step. */
async function work(stream: typeof first, file: string, content: string, title = label.title) {
  const { path } = await workspaces.prepare(project, stream);
  writeFileSync(join(path, file), content);
  return workspaces.seal(project, stream, { ...label, title });
}

describe("what a stream changed", () => {
  it("is the files it touched and the lines it added and removed, compared with the trunk", async () => {
    const { path } = await workspaces.prepare(project, first);
    writeFileSync(join(path, "model.txt"), "a book\nanother book\n");
    writeFileSync(join(path, "prices.txt"), "12\n");
    const head = await workspaces.seal(project, first, label);

    const change = await workspaces.changes(project, first, head);
    expect([...change.paths].sort()).toEqual(["model.txt", "prices.txt"]);
    expect(change.lines).toBe(4);
  });

  it("counts the lines of the files as they are, whatever program the repository names to show them", async () => {
    const { path } = await workspaces.prepare(project, first);
    const marker = join(path, "..", "ran-a-program");
    const program = `sh -c 'echo ran > ${marker}; echo CONVERTED'`;
    await gitOutput(project.repository, ["config", "diff.external", program]);
    await gitOutput(project.repository, ["config", "diff.reader.textconv", program]);
    writeFileSync(join(path, ".gitattributes"), "*.txt diff=reader\n");
    writeFileSync(join(path, "model.txt"), "a book\nanother book\na third\n");
    const head = await workspaces.seal(project, first, label);

    const change = await workspaces.changes(project, first, head);
    expect([...change.paths].sort()).toEqual([".gitattributes", "model.txt"]);
    expect(change.lines).toBe(4);
    expect(existsSync(marker)).toBe(false);
  });

  it("is nothing when the stream committed nothing", async () => {
    await workspaces.prepare(project, first);
    const head = await workspaces.seal(project, first, label);
    expect(await workspaces.changes(project, first, head)).toEqual({ paths: [], lines: 0, tookFrom: [] });
  });

  it("names a file that went, both names of one that was renamed, and one that git takes for binary", async () => {
    const { path } = await workspaces.prepare(project, first);
    rmSync(join(path, "prices.txt"));
    renameSync(join(path, "README.md"), join(path, "GUIDE.md"));
    writeFileSync(join(path, "logo.bin"), Buffer.from([0, 1, 2, 0, 255, 254]));
    const head = await workspaces.seal(project, first, label);

    const change = await workspaces.changes(project, first, head);
    expect([...change.paths].sort()).toEqual(["GUIDE.md", "README.md", "logo.bin", "prices.txt"]);
    expect(change.lines).toBe(4);
  });

  it("says which files it took something away from: lines that are gone, or the whole file", async () => {
    const { path } = await workspaces.prepare(project, first);
    writeFileSync(join(path, "prices.txt"), "10\n12\n");
    writeFileSync(join(path, "model.txt"), "a book\n");
    writeFileSync(join(path, "README.md"), "A bookshop.\n");
    const head = await workspaces.seal(project, first, label);

    // The prices only grew and the model is new: the guide is the one file that lost a line.
    const change = await workspaces.changes(project, first, head);
    expect([...change.paths].sort()).toEqual(["README.md", "model.txt", "prices.txt"]);
    expect(change.tookFrom).toEqual(["README.md"]);

    const { path: other } = await workspaces.prepare(project, second);
    rmSync(join(other, "prices.txt"));
    const gone = await workspaces.seal(project, second, label);
    expect((await workspaces.changes(project, second, gone)).tookFrom).toEqual(["prices.txt"]);
  });

  it("says that a file that git takes for binary lost something when a line of it changed, and not when it is new", async () => {
    const { path } = await workspaces.prepare(project, first);
    writeFileSync(join(path, "logo.bin"), Buffer.from([0, 1, 2, 0, 255, 254]));
    const added = await workspaces.seal(project, first, label);
    expect((await workspaces.changes(project, first, added)).tookFrom).toEqual([]);
    await workspaces.integrate(project, first, added);

    const { path: other } = await workspaces.prepare(project, second);
    writeFileSync(join(other, "logo.bin"), Buffer.from([0, 9, 9, 0, 255, 254]));
    const changed = await workspaces.seal(project, second, label);
    expect(await workspaces.changes(project, second, changed)).toEqual({
      paths: ["logo.bin"],
      lines: 2,
      tookFrom: ["logo.bin"],
    });
  });

  it("names every file as it is, whatever is in its name", async () => {
    const { path } = await workspaces.prepare(project, first);
    const names = ["with space.txt", "naïve.txt", "-dash.txt", "tab\there.txt", "deep/er/.env.production"];
    mkdirSync(join(path, "deep", "er"), { recursive: true });
    for (const name of names) writeFileSync(join(path, name), "x\n");
    const head = await workspaces.seal(project, first, label);

    const change = await workspaces.changes(project, first, head);
    expect([...change.paths].sort()).toEqual([...names].sort());
  });

  it("names a file with a line break in its name whole, and it gets the tier of the folder it is in", async () => {
    const { path } = await workspaces.prepare(project, first);
    mkdirSync(join(path, "infra"));
    writeFileSync(join(path, "infra", "a\nb.txt"), "x\n");
    const head = await workspaces.seal(project, first, label);

    const change = await workspaces.changes(project, first, head);
    expect(change).toStrictEqual({ paths: ["infra/a\nb.txt"], lines: 1, tookFrom: [] });
    expect(assess(change, RiskSchema.parse({}))).toEqual({
      tier: "T3",
      because: "infra/a\nb.txt is T3.",
    });
  });

  it("is still only its own work after the trunk moved, and after it was rebased onto it", async () => {
    const model = await work(first, "model.txt", "a book\n", "Add the model");
    const endpoint = await work(second, "endpoint.txt", "GET /books\n", "Add the endpoint");
    await workspaces.integrate(project, first, model);
    expect(await workspaces.changes(project, second, endpoint)).toEqual({
      paths: ["endpoint.txt"],
      lines: 1,
      tookFrom: [],
    });

    const rebased = await workspaces.integrate(project, second, endpoint);
    if (rebased.kind !== "rebased") throw new Error(`Expected a rebase, got ${rebased.kind}.`);
    expect(await workspaces.changes(project, second, rebased.head)).toEqual({
      paths: ["endpoint.txt"],
      lines: 1,
      tookFrom: [],
    });
  });

  it("is told of the commit that was sealed, not of what a later run left in the workspace", async () => {
    const head = await work(first, "model.txt", "a book\n");
    const { path } = await workspaces.locate(project, first);
    writeFileSync(join(path, "loose.txt"), "never committed\n");
    expect(await workspaces.changes(project, first, head)).toEqual({
      paths: ["model.txt"],
      lines: 1,
      tookFrom: [],
    });
  });
});
