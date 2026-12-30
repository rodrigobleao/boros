import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Finding, type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { ProjectIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitCheckup } from "../checkup.ts";
import { gitOutput, gitOutputWithFilesAllowed } from "../shared/git.ts";
import { createRemote, createRepository, pushedElsewhere } from "../testing/index.ts";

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

describe("a look at the remote of a project", () => {
  const remoteOk = (seen: string): Finding => ({ name: "remote", project: SHOP, status: "ok", seen });

  it("says that the trunk here holds what the branch there holds", async () => {
    const remote = await createRemote(folder, repository);
    const [, found] = await lookAt(shop({ remote: { url: remote } }));
    expect(found).toEqual(remoteOk("The remote answers, and the trunk here holds what its branch holds."));
  });

  it("says that the remote holds commits that were not read yet, without reading them", async () => {
    const remote = await createRemote(folder, repository);
    const theirs = await pushedElsewhere(folder, remote, "prices.txt", "12\n");
    const [, found] = await lookAt(shop({ remote: { url: remote } }));
    expect(found).toEqual(
      remoteOk(
        "The remote answers, and its branch holds commits that were not read yet: whether they grew from the trunk here is known when boros next reads the remote.",
      ),
    );
    await expect(gitOutput(repository, ["cat-file", "-e", theirs])).rejects.toThrow();
  });

  it("says that the trunk here is behind, once the commits of the remote were read", async () => {
    const remote = await createRemote(folder, repository);
    await pushedElsewhere(folder, remote, "prices.txt", "12\n");
    await gitOutputWithFilesAllowed(repository, [
      "fetch",
      "--quiet",
      remote,
      "+refs/heads/main:refs/boros/remote/main",
    ]);
    const [, found] = await lookAt(shop({ remote: { url: remote } }));
    expect(found).toEqual(
      remoteOk(
        "The remote answers, and the trunk here is behind its branch, and moves when boros next reads the remote.",
      ),
    );
  });

  it("says that the trunk here is ahead when it holds work that the remote lacks", async () => {
    const remote = await createRemote(folder, repository);
    await pushedElsewhere(folder, repository, "prices.txt", "12\n");
    const [, found] = await lookAt(shop({ remote: { url: remote } }));
    expect(found).toEqual(
      remoteOk(
        "The remote answers, and the trunk here holds work that its branch lacks, which boros sends there when it next reads the remote.",
      ),
    );
  });

  it("is wrong when each holds what the other does not, and names both commits to the command line", async () => {
    const remote = await createRemote(folder, repository);
    const theirs = await pushedElsewhere(folder, remote, "prices.txt", "12\n");
    await gitOutputWithFilesAllowed(repository, [
      "fetch",
      "--quiet",
      remote,
      "+refs/heads/main:refs/boros/remote/main",
    ]);
    const ours = await pushedElsewhere(folder, repository, "stock.txt", "3\n");

    const [, found] = await lookAt(shop({ remote: { url: remote, branch: "main" } }));

    expect(found).toEqual({
      name: "remote",
      project: "shop",
      status: "wrong",
      seen: "The trunk main here and the branch main of the remote each hold what the other does not.",
      said: `${ours} here and ${theirs} there`,
      advice:
        "Someone wrote the history of one of them again. Decide which of the two is right and make the other follow it by hand, with git: boros moves neither.",
    });
  });

  it("is wrong when the remote does not answer, with what git said", async () => {
    const [, found] = await lookAt(shop({ remote: { url: join(folder, "nowhere.git") } }));
    expect(found).toEqual({
      name: "remote",
      project: "shop",
      status: "wrong",
      seen: "The remote did not answer a reading of its branch main.",
      said: expect.stringContaining("nowhere.git"),
      advice:
        "Check the address in `remote.url`, that this machine reaches it, and that the program of `remote.credentials` hands over a secret that may read it.",
    });
  });

  it("is wrong when the remote has no such branch", async () => {
    const remote = await createRemote(folder, repository);
    const [, found] = await lookAt(shop({ remote: { url: remote, branch: "release" } }));
    expect(found).toEqual({
      name: "remote",
      project: "shop",
      status: "wrong",
      seen: "The remote answers and holds no branch release, which is the trunk of the project there.",
      advice: "Push the trunk to that branch of the remote, or correct `remote.branch` in the project file.",
    });
  });
});
