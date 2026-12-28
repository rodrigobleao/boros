import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { InstantSchema } from "@boros/kernel";
import { git, gitOutput } from "@boros/workspace-git";
import { commitAt, watchingGit } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installTestProject, startInstallation, type TestInstallation } from "../../testing/installation.ts";
import { backup, type Manifest, rehearse, restore } from "../backup.ts";

const TIMEOUT_MS = 60_000;
const MADE_AT = InstantSchema.parse(Date.UTC(2026, 11, 23, 9));
const CANDIDATE = "refs/boros/candidate/boros/books";
const SHELF = "refs/boros/shelved/boros/books";
const OF_AN_UNKNOWN_KIND = "refs/boros/kind-of-tomorrow/boros/books";

let installed: TestInstallation;
let repository: string;
beforeEach(async () => {
  installed = await installTestProject();
  startInstallation(installed);
  repository = installed.project.repository;
});
afterEach(() => installed.remove());

const trunks = { shop: "main" };
const copyAt = () => join(installed.folder, "backup");
const bundleAt = () => join(copyAt(), "shop.bundle");
const backUp = () => backup(installed.dataDir, [installed.project], copyAt(), MADE_AT);

async function keepCommitOfNoBranchAs(name: string): Promise<string> {
  const commit = await gitOutput(repository, ["commit-tree", "main^{tree}", "-p", "main", "-m", name]);
  await gitOutput(repository, ["update-ref", name, commit]);
  return commit;
}

function loseTheInstallation(): void {
  rmSync(installed.dataDir, { recursive: true, force: true });
  rmSync(repository, { recursive: true, force: true });
}

const restoreInPlace = () => restore(copyAt(), installed.dataDir, [installed.project]);

function writeListForTheBundleThere(manifest: Manifest, entry: object): void {
  const sha256 = createHash("sha256").update(readFileSync(bundleAt())).digest("hex");
  const repositories = [{ project: "shop", file: "shop.bundle", sha256, ...entry }];
  writeFileSync(join(copyAt(), "backup.json"), JSON.stringify({ ...manifest, repositories }));
}

describe("the names in the list of a backup", () => {
  it(
    "are the branches, the tags and everything under refs/boros/ that the repository held, and no other",
    async () => {
      await gitOutput(repository, ["branch", "boros/books", "main"]);
      await gitOutput(repository, ["tag", "v1", "main"]);
      const others = ["refs/remotes/origin/main", "refs/stash"];
      for (const name of [CANDIDATE, OF_AN_UNKNOWN_KIND, ...others]) await keepCommitOfNoBranchAs(name);

      const { repositories } = await backUp();

      expect(repositories.map(({ names }) => names)).toEqual([
        [CANDIDATE, OF_AN_UNKNOWN_KIND, "refs/heads/boros/books", "refs/heads/main", "refs/tags/v1"],
      ]);
      expect((await rehearse(copyAt(), trunks)).problems).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "are none for a repository that holds only names a restore does not promise",
    async () => {
      await gitOutput(repository, ["update-ref", "refs/remotes/origin/main", "main"]);
      await gitOutput(repository, ["update-ref", "-d", "refs/heads/main"]);
      expect((await backUp()).repositories.map(({ names }) => names)).toEqual([[]]);
    },
    TIMEOUT_MS,
  );
});

describe("a backup of a repository whose names come and go", () => {
  it(
    "passes its rehearsal when a name is removed and another is made while it is taken",
    async () => {
      await keepCommitOfNoBranchAs(CANDIDATE);
      const stopWatching = watchingGit(join(installed.folder, "watch"), {
        before: `case "$*" in *"bundle create"*) "$REAL_GIT" update-ref -d ${CANDIDATE} ;; esac`,
        after: `case "$*" in *"bundle create"*) "$REAL_GIT" update-ref ${SHELF} main ;; esac`,
      });
      const manifest = await backUp().finally(stopWatching);

      expect((await git(repository, ["rev-parse", "--verify", CANDIDATE])).ok).toBe(false);
      expect(await commitAt(repository, SHELF)).toBe(await commitAt(repository, "main"));
      expect(manifest.repositories.map(({ names }) => names)).toEqual([["refs/heads/main"]]);
      expect((await rehearse(copyAt(), trunks)).problems).toEqual([]);
    },
    TIMEOUT_MS,
  );
});

describe("the rehearsal of a backup whose bundle is not whole", () => {
  it(
    "names each name that the list says and the restored repository lacks, and a restore puts nothing in place",
    async () => {
      await keepCommitOfNoBranchAs(CANDIDATE);
      await keepCommitOfNoBranchAs(SHELF);
      const manifest = await backUp();
      await gitOutput(repository, ["bundle", "create", bundleAt(), "main"]);
      writeListForTheBundleThere(manifest, { names: manifest.repositories[0]?.names });
      loseTheInstallation();

      const problems = [CANDIDATE, SHELF].map((name) => `The restored repository of shop lacks ${name}.`);
      expect((await rehearse(copyAt(), trunks)).problems).toEqual(problems);
      expect((await restoreInPlace()).problems).toEqual(problems);
      expect([existsSync(installed.dataDir), existsSync(repository)]).toEqual([false, false]);
    },
    TIMEOUT_MS,
  );

  it(
    "says that the repository cannot be restored when only a name beside its branches cannot be",
    async () => {
      const kept = await keepCommitOfNoBranchAs(CANDIDATE);
      const manifest = await backUp();
      const whole = readFileSync(bundleAt(), "latin1");
      const spoiled = whole.replace(`${kept} ${CANDIDATE}`, `${"1".repeat(kept.length)} ${CANDIDATE}`);
      writeFileSync(bundleAt(), spoiled, "latin1");
      writeListForTheBundleThere(manifest, { names: manifest.repositories[0]?.names });

      const { problems } = await rehearse(copyAt(), trunks);

      expect(problems).toEqual([
        expect.stringMatching(/^The repository of shop cannot be restored: git clone .+ failed in .+: /),
      ]);
      const [, saidByGit] = problems.join().split(` failed in ${copyAt()}: `);
      expect(saidByGit).toContain("1".repeat(kept.length));
      expect(saidByGit).not.toContain("shop.git");
    },
    TIMEOUT_MS,
  );
});

describe("a restore of the names beside the branches", () => {
  it(
    "brings back a name of a kind that no code knows, at its commit, and leaves no remote",
    async () => {
      const kept = await keepCommitOfNoBranchAs(OF_AN_UNKNOWN_KIND);
      await backUp();
      loseTheInstallation();

      expect((await restoreInPlace()).problems).toEqual([]);
      expect(await commitAt(repository, OF_AN_UNKNOWN_KIND)).toBe(kept);
      expect(await gitOutput(repository, ["remote"])).toBe("");
    },
    TIMEOUT_MS,
  );

  it(
    "is made from a list that was written before lists held names",
    async () => {
      const trunk = await commitAt(repository, "main");
      const kept = await keepCommitOfNoBranchAs(CANDIDATE);
      writeListForTheBundleThere(await backUp(), {});
      expect(readFileSync(join(copyAt(), "backup.json"), "utf8")).not.toContain('"names"');
      loseTheInstallation();

      expect((await rehearse(copyAt(), trunks)).problems).toEqual([]);
      expect((await restoreInPlace()).problems).toEqual([]);
      expect(await commitAt(repository, "main")).toBe(trunk);
      expect(await commitAt(repository, CANDIDATE)).toBe(kept);
    },
    TIMEOUT_MS,
  );

  it(
    "is made from the bundle that the list names, which is the one that was rehearsed",
    async () => {
      const kept = await keepCommitOfNoBranchAs(CANDIDATE);
      writeListForTheBundleThere(await backUp(), { file: "renamed.bundle" });
      renameSync(bundleAt(), join(copyAt(), "renamed.bundle"));
      loseTheInstallation();

      expect((await restoreInPlace()).problems).toEqual([]);
      expect(await commitAt(repository, CANDIDATE)).toBe(kept);
    },
    TIMEOUT_MS,
  );

  it(
    "is good for a repository that also holds names of a remote",
    async () => {
      await keepCommitOfNoBranchAs("refs/remotes/origin/main");
      await backUp();
      expect(await rehearse(copyAt(), trunks)).toMatchObject({ streams: 0, problems: [] });
    },
    TIMEOUT_MS,
  );
});
