import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { createRepository } from "../../testing/index.ts";
import { MAX_MARK_TEXT_CHARS, MAX_MARKS_LEFT } from "../marks.ts";

const root = mkdtempSync(join(tmpdir(), "boros-marks-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const label = { ask: 1, step: 0, attempt: 1, title: "Change the prices" };

/** A file of the project that holds the marks of git on purpose, as a test of a tool that finds them would. */
const ON_PURPOSE = "<<<<<<< ours\nkept\n=======\ntheirs\n>>>>>>> theirs\n";

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const files = { "prices.txt": "10\n", "taxes.txt": "1\n", "sample.txt": ON_PURPOSE };
  const repository = await createRepository(folder, files);
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

async function work(stream: typeof first, files: Record<string, string>) {
  const { path } = await workspaces.reopen(project, stream);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(path, name), content);
  return workspaces.seal(project, stream, label);
}

/** Both streams change the prices and the taxes, and the trunk takes the first one first. */
async function replanted(): Promise<string> {
  const lowered = await work(second, { "prices.txt": "8\n", "taxes.txt": "0\n", "notes.txt": "cheaper\n" });
  const raised = await work(first, { "prices.txt": "12\n", "taxes.txt": "2\n" });
  expect(await workspaces.integrate(project, first, raised)).toMatchObject({ kind: "merged" });
  expect(await workspaces.integrate(project, second, lowered)).toEqual({
    kind: "conflict",
    clashing: { count: 2, paths: ["prices.txt", "taxes.txt"] },
  });
  return (await workspaces.replant(project, second)).path;
}

/** What git writes after the mark that closes a clash: the commit that the work of the stream came from. */
async function theirs(): Promise<string> {
  return gitOutput(project.repository, ["rev-parse", "refs/boros/replanted/boros/stream-2"]);
}

describe("the lines that still hold conflict marks after a replanting", () => {
  it("are the marks of each file that clashed, with their line and what they say", async () => {
    await replanted();
    const work = await theirs();

    expect(await workspaces.marksLeft(project, second)).toEqual([
      { path: "prices.txt", line: 1, text: "<<<<<<< HEAD" },
      { path: "prices.txt", line: 5, text: `>>>>>>> ${work}` },
      { path: "taxes.txt", line: 1, text: "<<<<<<< HEAD" },
      { path: "taxes.txt", line: 5, text: `>>>>>>> ${work}` },
    ]);
  });

  it("are none once the files are settled, and only the ones left in a file settled in part", async () => {
    const path = await replanted();
    writeFileSync(join(path, "prices.txt"), "9\n");
    expect(await workspaces.marksLeft(project, second)).toEqual([
      { path: "taxes.txt", line: 1, text: "<<<<<<< HEAD" },
      { path: "taxes.txt", line: 5, text: `>>>>>>> ${await theirs()}` },
    ]);

    writeFileSync(join(path, "taxes.txt"), "1\n");
    expect(await workspaces.marksLeft(project, second)).toEqual([]);
  });

  it("never come from a file that was not in the clash, whatever it holds", async () => {
    const path = await replanted();
    writeFileSync(join(path, "notes.txt"), ON_PURPOSE);
    writeFileSync(join(path, "prices.txt"), "9\n");
    writeFileSync(join(path, "taxes.txt"), "1\n");

    expect(await workspaces.marksLeft(project, second)).toEqual([]);
  });

  it("leave out a line of = alone, a mark that does not start its line, and seven signs with no space", async () => {
    const path = await replanted();
    writeFileSync(join(path, "prices.txt"), "=======\n  <<<<<<< HEAD\n>>>>>>>\nsee >>>>>>> here\n");
    writeFileSync(join(path, "taxes.txt"), "<<<<<<<< eight\n1\n");

    expect(await workspaces.marksLeft(project, second)).toEqual([]);
  });

  it("skip a file that clashed and that the agent removed", async () => {
    const path = await replanted();
    rmSync(join(path, "prices.txt"));
    writeFileSync(join(path, "taxes.txt"), "1\n");

    expect(await workspaces.marksLeft(project, second)).toEqual([]);
  });

  it("skip a file that clashed and that the agent made a link, whatever the link leads to", async () => {
    const path = await replanted();
    rmSync(join(path, "prices.txt"));
    symlinkSync(join(path, "sample.txt"), join(path, "prices.txt"));
    writeFileSync(join(path, "taxes.txt"), "1\n");

    expect(await workspaces.marksLeft(project, second)).toEqual([]);
  });

  it("are cut to a number of lines, and each line to a length, that fit in what a gate says", async () => {
    const path = await replanted();
    const long = `<<<<<<< ${"x".repeat(MAX_MARK_TEXT_CHARS)}`;
    writeFileSync(join(path, "prices.txt"), `${long}\n`.repeat(MAX_MARKS_LEFT + 1));
    writeFileSync(join(path, "taxes.txt"), "1\n");

    const marks = await workspaces.marksLeft(project, second);
    expect(marks).toHaveLength(MAX_MARKS_LEFT);
    expect(marks.map((mark) => mark.line)).toEqual(Array.from({ length: MAX_MARKS_LEFT }, (_, at) => at + 1));
    expect(marks[0]?.text).toBe(long.slice(0, MAX_MARK_TEXT_CHARS));
  });

  it("name every file that still holds marks before a second line of any, when they are cut", async () => {
    const path = await replanted();
    writeFileSync(join(path, "prices.txt"), "<<<<<<< HEAD\n".repeat(MAX_MARKS_LEFT + 1));

    const marks = await workspaces.marksLeft(project, second);
    const prices = Array.from({ length: MAX_MARKS_LEFT - 2 }, (_, at) => `prices.txt:${at + 1}`);
    expect(marks.map((mark) => `${mark.path}:${mark.line}`)).toEqual([
      ...prices,
      "taxes.txt:1",
      "taxes.txt:5",
    ]);
  });

  it("are the same when the replanting is done again, and when boros starts again", async () => {
    await replanted();
    const before = await workspaces.marksLeft(project, second);
    expect(before).toHaveLength(4);

    await workspaces.replant(project, second);
    expect(await workspaces.marksLeft(project, second)).toEqual(before);
    const again = new GitWorkspaces(join(folder, "workspaces"));
    expect(await again.marksLeft(project, second)).toEqual(before);
  });

  it("are none when the replanting clashed nowhere, and none after the next step is prepared", async () => {
    await work(second, { "notes.txt": "cheaper\n" });
    const { path } = await workspaces.replant(project, second);
    writeFileSync(join(path, "taxes.txt"), "<<<<<<< not from git\n");
    expect(await workspaces.marksLeft(project, second)).toEqual([]);

    await replantedAgainWithMarks();
    const prepared = await workspaces.prepare(project, second);
    // The next step writes such lines on purpose in the file that clashed before.
    writeFileSync(join(prepared.path, "prices.txt"), ON_PURPOSE);
    expect(await workspaces.marksLeft(project, second)).toEqual([]);
  });

  it("are none in a stream that was never replanted", async () => {
    await work(second, { "prices.txt": ON_PURPOSE });
    expect(await workspaces.marksLeft(project, second)).toEqual([]);
  });

  it("are not asked of a stream that has no workspace", async () => {
    await expect(workspaces.marksLeft(project, second)).rejects.toThrow(
      "The workspace of the stream stream-2 is missing.",
    );
  });
});

/** The second stream, which had nothing to settle, now clashes with a trunk that moved after it. */
async function replantedAgainWithMarks(): Promise<void> {
  const lowered = await work(second, { "prices.txt": "8\n" });
  const raised = await work(first, { "prices.txt": "12\n" });
  await workspaces.integrate(project, first, raised);
  expect(await workspaces.integrate(project, second, lowered)).toEqual({
    kind: "conflict",
    clashing: { count: 1, paths: ["prices.txt"] },
  });
  await workspaces.replant(project, second);
  expect(await workspaces.marksLeft(project, second)).not.toEqual([]);
}
