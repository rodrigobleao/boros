import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gitOutput, gitOutputWithFilesAllowed } from "../../shared/git.ts";
import {
  commitAt,
  createRemote,
  createRepository,
  pushedElsewhere,
  watchingGit,
} from "../../testing/index.ts";
import { TRUNK_FOR_LOOK } from "../trunk-for-look.ts";

let folder: string;
let project: ProjectConfig;
let start: CommitId;
let moved: CommitId;
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "boros-trunk-for-look-"));
  const repository = await createRepository(folder, { "README.md": "A shop.\n", "prices.txt": "10\n" });
  start = CommitIdSchema.parse(await commitAt(repository, "refs/heads/main"));
  const seed = join(folder, "seed");
  await gitOutput(seed, ["mv", "prices.txt", "costs.txt"]);
  await gitOutput(seed, ["commit", "--quiet", "--message", "Move the prices"]);
  await gitOutputWithFilesAllowed(seed, ["push", "--quiet", repository, "HEAD:refs/heads/main"]);
  moved = CommitIdSchema.parse(await commitAt(repository, "refs/heads/main"));
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe("the trunk of a repository, read for a look", () => {
  it("has the files of the trunk or of the commit that is named, and the moves up to a commit", async () => {
    const now = { commit: moved, paths: ["README.md", "costs.txt"] };
    expect(await TRUNK_FOR_LOOK.listFilesOfTrunk(project)).toEqual(now);
    const before = { commit: start, paths: ["README.md", "prices.txt"] };
    expect(await TRUNK_FOR_LOOK.listFilesOfTrunk(project, start)).toEqual(before);
    const moves = [{ from: "prices.txt", to: "costs.txt" }];
    expect(await TRUNK_FOR_LOOK.listMovesOldestFirst(project, moved)).toEqual(moves);
    expect(await TRUNK_FOR_LOOK.listMovesOldestFirst(project, start)).toEqual([]);
  });

  it("is read with no folder of records made, no lock taken away and nothing fetched from a remote", async () => {
    const remote = await createRemote(folder, project.repository);
    await pushedElsewhere(folder, remote, "new.txt", "a page\n");
    const lock = join(project.repository, "packed-refs.lock");
    writeFileSync(lock, "");
    const kept = ProjectConfigSchema.parse({ ...project, remote: { url: remote } });

    expect((await TRUNK_FOR_LOOK.listFilesOfTrunk(kept)).commit).toBe(moved);
    await TRUNK_FOR_LOOK.listMovesOldestFirst(kept, moved);

    expect(existsSync(join(project.repository, "boros-at-work"))).toBe(false);
    expect(existsSync(lock)).toBe(true);
    expect(await commitAt(project.repository, "refs/heads/main")).toBe(moved);
  });

  it("is read by gits that leave no record of themselves in the repository while they work", async () => {
    const records = join(project.repository, "boros-at-work");
    mkdirSync(records);
    const seen = join(folder, "seen.txt");
    const stopWatching = watchingGit(join(folder, "bin"), {
      after: `echo "records: $(ls '${records}')" >> '${seen}'`,
    });
    try {
      await TRUNK_FOR_LOOK.listFilesOfTrunk(project);
      await TRUNK_FOR_LOOK.listMovesOldestFirst(project, moved);
    } finally {
      stopWatching();
    }
    expect(readFileSync(seen, "utf8")).toBe("records: \nrecords: \nrecords: \n");
  });

  it("is a failure with what git said when the repository or its trunk is not there", async () => {
    const withoutTrunk = ProjectConfigSchema.parse({ ...project, trunk: "gone" });
    await expect(TRUNK_FOR_LOOK.listFilesOfTrunk(withoutTrunk)).rejects.toThrow(
      /rev-parse refs\/heads\/gone failed in \/: [\s\S]*fatal: /,
    );
    const nowhere = ProjectConfigSchema.parse({ ...project, repository: join(folder, "nowhere.git") });
    await expect(TRUNK_FOR_LOOK.listFilesOfTrunk(nowhere)).rejects.toThrow("fatal: ");
    await expect(TRUNK_FOR_LOOK.listMovesOldestFirst(nowhere, moved)).rejects.toThrow("fatal: ");
  });
});
