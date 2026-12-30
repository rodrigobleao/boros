import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { afterAll, describe, expect, it } from "vitest";
import { settingsFrom } from "../../installation/settings.ts";
import { compose, makeWorkspacesAndGates } from "../compose.ts";

const root = mkdtempSync(join(tmpdir(), "boros-paths-opened-to-write-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const MACHINE = { home: "/home/ana", execPath: "/home/ana/.nodes/24/bin/node" };
const shop = ProjectConfigSchema.parse({
  id: "shop",
  organization: "acme",
  repository: "/repositories/shop.git",
});
const blog = ProjectConfigSchema.parse({
  id: "blog",
  organization: "acme",
  repository: "/elsewhere/blog.git",
});

function settingsThatOpenToWrite(path: string) {
  return settingsFrom({ isolation: { writablePaths: [path] } });
}

function openToWriteWhileServing(path: string, projects: readonly ProjectConfig[]) {
  const isolationOfPolicy = settingsThatOpenToWrite(path).isolation;
  const dataDir = join(root, "data");
  return makeWorkspacesAndGates({ dataDir, projects, isolationOfPolicy }, MACHINE).isolation.writablePaths;
}

describe("a folder that the policy opens to write, beside the projects that boros serves", () => {
  it.each([
    "/elsewhere/blog.git",
    "/elsewhere/blog.git/hooks",
    "/elsewhere",
    relative(process.cwd(), "/elsewhere"),
  ])("is refused when %s is, lies in or holds the repository of the second project", (path) => {
    expect(() => openToWriteWhileServing(path, [shop, blog])).toThrow(
      `${path} cannot be opened to write: it is, holds or lies in /elsewhere/blog.git, which no run may write.`,
    );
    expect(openToWriteWhileServing(path, [shop])).toEqual([path]);
  });

  it("is refused when it is the home of the machine, and allowed when it is a folder inside it", () => {
    expect(() => openToWriteWhileServing("/home/ana", [shop])).toThrow(
      "/home/ana cannot be opened to write: it is, or holds, the home of the user, /home/ana.",
    );
    expect(openToWriteWhileServing("/home/ana/.cache", [shop])).toEqual(["/home/ana/.cache"]);
  });

  it("keeps the application from being made, and its database too, when it opens the repository of another project", () => {
    const dataDir = join(root, "refused");
    const settings = settingsThatOpenToWrite("/elsewhere");
    expect(() => compose({ dataDir, project: shop, others: [blog], settings })).toThrow(
      "/elsewhere cannot be opened to write: it is, holds or lies in /elsewhere/blog.git, which no run may write.",
    );
    expect(existsSync(join(dataDir, "boros.db"))).toBe(false);
  });
});
