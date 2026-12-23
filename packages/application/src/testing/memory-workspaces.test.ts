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
    read: (folder, path) => world.memory.read(folder, path),
    moveTrunk: (path, content) => world.memory.repository.land(path, content),
    trunk: () => world.trunk,
    offered: (stream) => world.memory.offered(stream),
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

  it("refuses to replant a stream that never had work of its own", async () => {
    const world = worldWith(STARTING_FILES);
    await world.prepare(TEST_PROJECT, first);
    await expect(world.replant(TEST_PROJECT, first)).rejects.toThrow(
      "The stream stream-1 has no work to replant.",
    );
  });
});

describe("the world in memory, where it keeps what the port promises and git does not yet", () => {
  // The same case is skipped, as a finding, in the tests of the adapter of git: `contract.test.ts` there.
  it("seals a step that changed nothing once, whatever was written before the seal is asked again", async () => {
    const world = worldWith(STARTING_FILES);
    const { path } = await world.prepare(TEST_PROJECT, first);
    const sealed = await world.seal(TEST_PROJECT, first, labelOf(1));

    world.memory.write(path, "late.txt", "written after the seal\n");
    expect(await world.seal(TEST_PROJECT, first, labelOf(1))).toBe(sealed);
    expect(sealed).toBe(world.trunk);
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
