import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../../project/project.ts";
import { testApplication } from "../../testing/fakes.ts";
import { streamOfShape } from "../../testing/weekly-readings.ts";
import { gatherNamesOfProject } from "../names-of-project.ts";

const credentials = ["hand-it-over"];
const shop = { id: "shop", organization: "acme", repository: "/data/till.git" };

async function namesOf(more: object) {
  const project = ProjectConfigSchema.parse({ ...shop, ...more });
  const app = testApplication({ project });
  app.world.memory.repository.land("src/price-table.ts", "prices");
  const history = streamOfShape("books");
  await app.store.transaction((tx) => tx.append(history));
  return gatherNamesOfProject(app, project, [history]);
}

describe("the names that no question may hold", () => {
  it("are those of the project, of its folder, of every stream, of every file and of who asked", async () => {
    const { files, ...others } = await namesOf({});
    expect(files).toContain("src/price-table.ts");
    expect(others).toEqual({
      project: ["shop", "acme"],
      repository: ["till", "till"],
      streams: ["books"],
      people: ["ana"],
    });
  });

  it.each([
    ["https://github.com/initech/ledger.git", ["initech", "ledger"]],
    ["git@github.com:initech/ledger.git", ["initech", "ledger"]],
    ["https://example.com/initech/ledger.git/", ["initech", "ledger"]],
    ["https://example.com/initech/ledger/", ["initech", "ledger"]],
    ["https://example.com/initech/my.gitops", ["initech", "my.gitops"]],
    ["file:///data/ledger.git", ["ledger"]],
    ["/data/ledger", ["ledger"]],
  ])("hold those of the remote %s: %o", async (url, parts) => {
    expect((await namesOf({ remote: { url } })).repository).toEqual(["till", ...parts]);
  });

  it("hold those of each repository of a forge, and each author of an issue once", async () => {
    const { repository, people } = await namesOf({
      remote: { url: "/data/ledger", credentials },
      checks: { repository: "one/checks" },
      issues: { repository: "two/issues", label: "boros", authors: ["ana", "bia"] },
      pullRequests: { repository: "three/pulls" },
    });
    expect(repository.slice(2)).toEqual(["one", "checks", "two", "issues", "three", "pulls"]);
    expect(people).toEqual(["ana", "bia"]);
  });
});
