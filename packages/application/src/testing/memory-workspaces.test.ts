import { describe, expect, it } from "vitest";
import { TEST_PROJECT } from "./projects.ts";
import { runRequest } from "./runtime-contract.ts";
import { describeWorkspaces } from "./workspaces-contract.ts";
import { first, labelOf, STARTING_FILES } from "./workspaces-under-test.ts";
import { FakeWorld } from "./world.ts";

/** The world in memory, with a trunk that holds the given files. */
function worldWith(files: Readonly<Record<string, string>>): FakeWorld {
  const world = new FakeWorld();
  for (const [path, content] of Object.entries(files)) world.memory.repository.land(path, content);
  return world;
}

describeWorkspaces("the world in memory", (files) => {
  const world = worldWith(files);
  return {
    workspaces: world,
    project: TEST_PROJECT,
    write: (folder, path, content) => world.memory.write(folder, path, content),
    remove: (folder, path) => world.memory.remove(folder, path),
    makeProgram: (folder, path) =>
      world.memory.write(folder, path, world.memory.read(folder, path) ?? "", "100755"),
    writeLink: (folder, path, target) => world.memory.write(folder, path, target, "120000"),
    read: (folder, path) => world.memory.read(folder, path),
    readPatch: (patch) => world.memory.ownChanges.readPatch(patch),
    moveTrunk: (path, content) => world.memory.repository.land(path, content),
    moveTrunkBackTo: (commit) => {
      world.memory.repository.trunk = commit;
    },
    trunk: () => world.trunk,
    offered: (stream) => world.memory.offered(stream),
    isReviewedKept: (commit) => world.memory.isReviewedKept(commit),
    messageOfLastSeal: (stream) => world.memory.messageOfLastSeal(stream),
  };
});

/** A commit that no repository of these tests ever made. */
const unknown = FakeWorld.commit(0xbad);

describe("the world in memory, asked what git would refuse too", () => {
  it("refuses a commit that its repository does not hold", async () => {
    const world = worldWith(STARTING_FILES);
    await world.prepare(TEST_PROJECT, first);
    await expect(world.changes(TEST_PROJECT, first, unknown)).rejects.toThrow(
      `The commit ${unknown} is not in the repository.`,
    );
    await expect(world.export(TEST_PROJECT, first, unknown)).rejects.toThrow("is not in the repository");
    await expect(world.trunkFile(TEST_PROJECT, "README.md", unknown)).rejects.toThrow(
      `The commit ${unknown} is not in the repository.`,
    );
  });

  it("refuses to take in a stream that has no workspace, when the trunk does not hold its commit", async () => {
    const world = worldWith(STARTING_FILES);
    await expect(world.locate(TEST_PROJECT, first)).rejects.toThrow(
      "The workspace of the stream stream-1 is missing.",
    );
    await expect(world.integrate(TEST_PROJECT, first, unknown)).rejects.toThrow(
      "The workspace of the stream stream-1 is missing.",
    );
  });

  it("has no message to read of a stream that committed nothing", async () => {
    const world = worldWith(STARTING_FILES);
    await world.prepare(TEST_PROJECT, first);
    expect(() => world.memory.messageOfLastSeal(first)).toThrow(
      "The stream stream-1 has no commit of its own.",
    );
  });
});

describe("a run of the world in memory", () => {
  it("writes ten lines in a file of its stream, so that it leaves work to commit and clashes with no other stream", async () => {
    const world = worldWith(STARTING_FILES);
    const workspace = await world.prepare(TEST_PROJECT, first);
    await world.start(runRequest({ path: workspace.path, id: "run-1" }));
    const commit = await world.seal(TEST_PROJECT, first, labelOf(1));

    expect(world.memory.read(workspace.path, "src/stream-1.ts")).toMatch(/^run-1 wrote the line 0\n/);
    expect(await world.changes(TEST_PROJECT, first, commit)).toEqual({
      paths: ["src/stream-1.ts"],
      lines: 10,
      tookFrom: [],
    });
    expect(world.log).toEqual(["run stream-1 step 0 attempt 1", "commit stream-1 step 0"]);
  });
});
