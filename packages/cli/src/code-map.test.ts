import { type CodeMap, type CodeMapRequest, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sayingWhy } from "./code-map.ts";

const shop = ProjectConfigSchema.parse({
  id: "shop",
  organization: "acme",
  repository: "/repositories/shop.git",
});
const blog = ProjectConfigSchema.parse({
  id: "blog",
  organization: "acme",
  repository: "/repositories/blog.git",
});

function asked(project = shop): CodeMapRequest {
  return {
    project,
    workspace: { stream: StreamIdSchema.parse("stream-1"), path: "/workspaces/stream-1" },
    maxChars: 6_000,
  };
}

/** A maker of maps that fails with each of the reasons in turn, and with the last one from then on. */
function failingWith(...reasons: unknown[]): CodeMap {
  let calls = 0;
  return {
    describe: () => Promise.reject(reasons[Math.min(calls++, reasons.length - 1)]),
  };
}

/** The lines that were said, and the function that takes them. */
function listening(): { lines: string[]; say: (line: string) => void } {
  const lines: string[] = [];
  return { lines, say: (line) => lines.push(line) };
}

afterEach(() => vi.restoreAllMocks());

describe("a maker of maps that says why a map could not be made", () => {
  it("passes on what was asked and the map that was made, and says nothing", async () => {
    const { lines, say } = listening();
    const requests: CodeMapRequest[] = [];
    const maps = sayingWhy(
      {
        describe: async (request) => {
          requests.push(request);
          return "shop/ (files: 1, lines: 3)";
        },
      },
      say,
    );
    const request = asked();

    expect(await maps.describe(request)).toBe("shop/ (files: 1, lines: 3)");
    expect(requests).toEqual([request]);
    expect(lines).toEqual([]);
  });

  it("says why in one line that names the project, and passes the failure on", async () => {
    const { lines, say } = listening();
    const failure = new Error("git ls-files -z failed in /workspaces/stream-1");
    const maps = sayingWhy(failingWith(failure), say);

    await expect(maps.describe(asked())).rejects.toBe(failure);
    expect(lines).toEqual([
      "boros: the map of the project shop could not be made, and its planner goes without one: git ls-files -z failed in /workspaces/stream-1",
    ]);
  });

  it("says a reason that is no error as it is", async () => {
    const { lines, say } = listening();
    await expect(sayingWhy(failingWith("the disk is gone"), say).describe(asked())).rejects.toBe(
      "the disk is gone",
    );
    expect(lines).toEqual([
      "boros: the map of the project shop could not be made, and its planner goes without one: the disk is gone",
    ]);
  });

  it("says once a failure that repeats, and says it again when the reason is another", async () => {
    const { lines, say } = listening();
    const maps = sayingWhy(failingWith(new Error("no git"), new Error("no git"), new Error("no disk")), say);

    for (let planning = 0; planning < 4; planning += 1) {
      await expect(maps.describe(asked())).rejects.toThrow();
    }
    expect(lines).toEqual([
      "boros: the map of the project shop could not be made, and its planner goes without one: no git",
      "boros: the map of the project shop could not be made, and its planner goes without one: no disk",
    ]);
  });

  it("says the same failure of another project too", async () => {
    const { lines, say } = listening();
    const maps = sayingWhy(failingWith(new Error("no git")), say);

    await expect(maps.describe(asked(shop))).rejects.toThrow("no git");
    await expect(maps.describe(asked(blog))).rejects.toThrow("no git");
    await expect(maps.describe(asked(shop))).rejects.toThrow("no git");
    expect(lines).toEqual([
      "boros: the map of the project shop could not be made, and its planner goes without one: no git",
      "boros: the map of the project blog could not be made, and its planner goes without one: no git",
    ]);
  });

  it("says it on the error output of boros, as a line, when it is told nowhere else to say it", async () => {
    const written: unknown[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      written.push(chunk);
      return true;
    });

    await expect(sayingWhy(failingWith(new Error("no git"))).describe(asked())).rejects.toThrow("no git");
    expect(written).toEqual([
      "boros: the map of the project shop could not be made, and its planner goes without one: no git\n",
    ]);
  });
});
