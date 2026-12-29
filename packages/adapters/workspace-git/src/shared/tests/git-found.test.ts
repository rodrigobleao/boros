import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { createRepository, fileAt } from "../../testing/index.ts";
import { findGit, git, gitIn } from "../git.ts";

const root = mkdtempSync(join(tmpdir(), "boros-git-found-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const started = process.env["PATH"] ?? "";
const real = findGit().program;
const marker = join(root, "ran.txt");

afterEach(() => {
  process.env["PATH"] = started;
  findGit();
  rmSync(marker, { force: true });
});

/** A folder that holds a program of this name, which leaves a line in the marker when it runs. */
function holding(folder: string, name: string, mode = 0o755): string {
  const place = join(root, folder);
  mkdirSync(place, { recursive: true });
  writeFileSync(join(place, name), `#!/bin/sh\necho ${folder} >> '${marker}'\n`, { mode });
  return place;
}

describe("git, as the folders of a PATH hold it", () => {
  it("is the first program of that name, by its whole path, and not a folder or a file that may not be run", () => {
    const nothing = join(root, "nothing-there");
    const aFolder = join(root, "a-folder");
    mkdirSync(join(aFolder, "git"), { recursive: true });
    const notRun = holding("not-run", "git", 0o644);
    const first = holding("first", "git");
    const second = holding("second", "git");
    const path = [nothing, aFolder, notRun, first, second].join(delimiter);

    expect(gitIn(path)).toEqual({ program: join(first, "git"), folders: path });
  });

  it("is looked for in no folder that is not named from the root, and such a folder is left out of the folders", () => {
    const planted = holding("planted", "git");
    const fromHere = relative(process.cwd(), planted);
    const first = holding("first", "git");

    const found = gitIn([".", "", fromHere, first].join(delimiter));
    expect(found).toEqual({ program: join(first, "git"), folders: first });
  });

  it("is called by its name alone when no folder holds it, and a call then answers that it failed", async () => {
    const nothing = join(root, "nothing-there");
    expect(gitIn(nothing)).toEqual({ program: "git", folders: nothing });

    findGit(nothing);
    expect(await git(root, ["--version"])).toMatchObject({ ok: false, output: "" });
  });
});

describe("a call to git in a folder where an agent wrote", () => {
  it("runs the git of the machine, and not a program named git in that folder, when the PATH starts with a dot", async () => {
    const workspace = holding("workspace", "git");
    process.env["PATH"] = `.${delimiter}${delimiter}${started}`;
    findGit();

    const asked = await git(workspace, ["--version"]);
    expect(asked).toMatchObject({ ok: true, output: expect.stringMatching(/^git version /) });
    expect(existsSync(marker)).toBe(false);
  });

  it("takes the candidate of a workspace that holds a program named git with the git of the machine", async () => {
    const folder = join(root, "a-project");
    const repository = await createRepository(folder, { "README.md": "A shop.\n" });
    const project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
    const workspaces = new GitWorkspaces(join(folder, "workspaces"));
    const stream = StreamIdSchema.parse("stream-1");
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "git"), `#!/bin/sh\necho planted >> '${marker}'\n`, { mode: 0o755 });
    process.env["PATH"] = `.${delimiter}${started}`;
    findGit();

    const { commit } = await workspaces.candidate(project, stream, EffectIdSchema.parse("round-1"));
    expect(await fileAt(repository, commit, "git")).toContain("echo planted");
    expect(existsSync(marker)).toBe(false);
  });

  it("runs git by its whole path, so no folder that a call names for the programs of git is searched for git", async () => {
    const workspace = holding("workspace", "git");

    const asked = await git(workspace, ["--version"], undefined, { PATH: "." });
    expect(asked.output).toMatch(/^git version /);
    expect(existsSync(marker)).toBe(false);
  });

  it("has git look for the programs it starts in the folders named from the root, and not in that folder", async () => {
    const workspace = holding("workspace", "planted-here");
    const tools = holding("tools", "kept-apart");
    process.env["PATH"] = `.${delimiter}${tools}${delimiter}${started}`;
    findGit();

    const apart = await git(workspace, ["-c", "alias.apart=!kept-apart", "apart"]);
    expect(apart.ok).toBe(true);
    rmSync(marker);
    const here = await git(workspace, ["-c", "alias.here=!planted-here", "here"]);
    expect(here.ok).toBe(false);
    expect(existsSync(marker)).toBe(false);
  });

  it("runs the git that was found at the first call, whatever is put in front of it afterwards", async () => {
    expect((await git(root, ["--version"])).ok).toBe(true);
    process.env["PATH"] = `${holding("in-front", "git")}${delimiter}${started}`;

    expect((await git(root, ["--version"])).output).toMatch(/^git version /);
    expect(existsSync(marker)).toBe(false);
    // Told to look again, as a test that watches git tells it, boros finds the one in front.
    expect(findGit().program).not.toBe(real);
  });
});
