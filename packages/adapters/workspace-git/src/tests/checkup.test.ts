import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Finding, type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { ProjectIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitCheckup } from "../checkup.ts";
import { gitOutput } from "../shared/git.ts";
import { commitAt, createRemote, createRepository, pushedElsewhere } from "../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-checkup-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let folder = "";
let repository = "";
let count = 0;
beforeEach(async () => {
  count += 1;
  folder = join(root, `case-${count}`);
  mkdirSync(folder);
  repository = await createRepository(folder, { "README.md": "A shop.\n" });
});

const SHOP = ProjectIdSchema.parse("shop");

function shop(more: object = {}): ProjectConfig {
  return ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository, ...more });
}

/** What a look at the shop finds of its repository and of its remote, after what it finds of git itself. */
async function lookAt(project: ProjectConfig): Promise<Finding[]> {
  const [git, ...rest] = await new GitCheckup().examine({ projects: [project] });
  expect(git).toMatchObject({ name: "git", status: "ok" });
  return rest;
}

/** Every file and folder under a folder, by its path from there. */
function everythingIn(top: string): string[] {
  return readdirSync(top, { recursive: true, encoding: "utf8" }).sort();
}

const NO_REMOTE: Finding = {
  name: "remote",
  project: SHOP,
  status: "absent",
  seen: "The project names no remote: its trunk moves in the repository of boros and nowhere else.",
};

const CLONE_IT =
  "A project that names no remote needs a bare repository that already holds its trunk main: make one with `git clone --bare` from where the project is kept, at the path that `repository` names in the project file.";

describe("a look at git, on this machine", () => {
  it("says which git is here and which is the least, and names itself", async () => {
    const part = new GitCheckup();
    const found = await part.examine({ projects: [] });

    expect(part.about).toBe("git");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ name: "git", status: "ok" });
    expect(found[0]?.seen).toMatch(/^git \d+\.\d+\.\d+ is here; boros needs 2\.38\.0 or newer\.$/);
  });

  it("finds the repository of a project with its trunk, and no remote where none is named", async () => {
    expect(await lookAt(shop())).toEqual([
      {
        name: "repository",
        project: "shop",
        where: repository,
        status: "ok",
        seen: "The repository is there and holds the trunk main.",
      },
      NO_REMOTE,
    ]);
  });

  it("changes nothing in a repository it looks at, and nothing at its remote", async () => {
    const remote = await createRemote(folder, repository);
    await pushedElsewhere(folder, remote, "prices.txt", "12\n");
    mkdirSync(join(repository, "boros-at-work"));
    const before = [everythingIn(repository), everythingIn(remote), await commitAt(repository, "main")];

    const found = await lookAt(shop({ remote: { url: remote } }));

    expect(found.map((finding) => finding.status)).toEqual(["ok", "ok"]);
    expect([everythingIn(repository), everythingIn(remote), await commitAt(repository, "main")]).toEqual(
      before,
    );
  });

  it("says how to make a repository that is not there, for a project with no remote", async () => {
    const gone = join(folder, "gone.git");
    expect(await lookAt(shop({ repository: gone }))).toEqual([
      {
        name: "repository",
        project: "shop",
        where: gone,
        status: "wrong",
        seen: "The repository of the project is not there.",
        advice: CLONE_IT,
      },
      NO_REMOTE,
    ]);
  });

  it("names boros init for a project with a remote, and still reads the remote", async () => {
    const remote = await createRemote(folder, repository);
    const found = await lookAt(shop({ repository: join(folder, "gone.git"), remote: { url: remote } }));
    expect(found).toEqual([
      expect.objectContaining({
        status: "wrong",
        seen: "The repository of the project is not there.",
        advice:
          "Run `boros init` with this project file: it makes the empty repository, and the trunk comes from the remote when the first stream starts.",
      }),
      {
        name: "remote",
        project: "shop",
        status: "ok",
        seen: "The remote answers, and its branch main is read when the first stream starts.",
      },
    ]);
  });

  it("refuses a folder that is no repository, and the data of a working copy", async () => {
    const plain = join(folder, "plain");
    mkdirSync(plain);
    const [notOne] = await lookAt(shop({ repository: plain }));
    expect(notOne).toEqual({
      name: "repository",
      project: "shop",
      where: plain,
      status: "wrong",
      seen: "The folder that the project names as its repository is no bare repository of git.",
      said: expect.stringContaining(plain),
      advice:
        "Name in `repository` a bare repository that boros owns, never the folder or the data of a working copy.",
    });

    const [working] = await lookAt(shop({ repository: join(folder, "seed", ".git") }));
    expect(working).toMatchObject({ status: "wrong", said: "false" });
    expect(working?.seen).toContain("no bare repository");
  });

  it("is wrong for a repository whose configuration names a program for git to run on files, and says which settings", async () => {
    await gitOutput(repository, ["config", "filter.planted.clean", "a-program"]);
    await gitOutput(repository, ["config", "diff.reader.textconv", "another"]);
    await gitOutput(repository, ["config", "merge.ours.name", "names no program"]);

    expect(await lookAt(shop())).toEqual([
      {
        name: "repository",
        project: SHOP,
        where: repository,
        status: "wrong",
        seen: "The configuration of the repository names a program that git runs on the files of a workspace.",
        said: "filter.planted.clean\ndiff.reader.textconv",
        advice:
          "Take those settings out of the `config` of the repository. A file of the workspace says which files go through such a program, an agent writes that file, and boros runs git outside every sandbox.",
      },
      NO_REMOTE,
    ]);
  });

  const nameInItsOwnFile = (name: string) => gitOutput(repository, ["config", name, "a-program"]);

  async function nameInAFileItIncludes(name: string): Promise<void> {
    const included = join(folder, "included");
    await gitOutput(repository, ["config", "--file", included, name, "a-program"]);
    await gitOutput(repository, ["config", "include.path", included]);
  }

  async function nameInItsWorktreeFile(name: string): Promise<void> {
    await gitOutput(repository, ["config", "extensions.worktreeConfig", "true"]);
    await gitOutput(repository, ["config", "--worktree", name, "a-program"]);
  }

  it.each([
    ["its own file", nameInItsOwnFile],
    ["a file that it includes", nameInAFileItIncludes],
    ["its config.worktree", nameInItsWorktreeFile],
  ])("is wrong when %s names a program, the one that compares every file among them", async (_file, name) => {
    const [sound] = await lookAt(shop());
    expect(sound?.status).toBe("ok");

    await name("diff.external");
    await name("filter.planted.smudge");
    const [found] = await lookAt(shop());
    expect(found).toMatchObject({ status: "wrong", said: "diff.external\nfilter.planted.smudge" });
  });

  it("takes an empty repository when the trunk comes from a remote, and not when it has none", async () => {
    const empty = join(folder, "empty.git");
    await gitOutput(folder, ["init", "--bare", "--quiet", "--initial-branch=main", empty]);
    const remote = await createRemote(folder, repository);

    const [fed] = await lookAt(shop({ repository: empty, remote: { url: remote } }));
    expect(fed).toEqual({
      name: "repository",
      project: "shop",
      where: empty,
      status: "ok",
      seen: "The repository is there and holds no trunk main yet: it comes from the remote when the first stream starts.",
    });

    const [alone] = await lookAt(shop({ trunk: "develop" }));
    expect(alone).toEqual({
      name: "repository",
      project: "shop",
      where: repository,
      status: "wrong",
      seen: "The repository is there and holds no branch develop, which the project names as its trunk.",
      advice: CLONE_IT.replace("trunk main", "trunk develop"),
    });
  });
});
