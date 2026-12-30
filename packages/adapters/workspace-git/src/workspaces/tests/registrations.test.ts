import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { createRepository } from "../../testing/index.ts";
import { whileShut } from "../../testing/shut-paths.ts";
import { registrationsOfWorkspace } from "../registrations.ts";

const stream = StreamIdSchema.parse("stream-1");

let folder: string;
let repository: string;
let workspacesFolder: string;
let workspace: string;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "boros-registrations-"));
  repository = await createRepository(folder, { "README.md": "A shop.\n" });
  workspacesFolder = join(folder, "workspaces");
  const project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspace = (await new GitWorkspaces(workspacesFolder).prepare(project, stream)).path;
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

function putFileInPlaceOfWorkspaces(): void {
  rmSync(workspacesFolder, { recursive: true });
  writeFileSync(workspacesFolder, "");
}

describe("the registration of a workspace", () => {
  it.each([
    ["is there", () => {}],
    ["is gone", () => rmSync(workspace, { recursive: true })],
    ["stood in a folder that became a file", putFileInPlaceOfWorkspaces],
  ])("is found when its folder %s", async (_name, change) => {
    change();
    expect(await registrationsOfWorkspace(repository, workspace)).toEqual([
      join(repository, "worktrees", stream),
    ]);
  });

  it("is not looked for past a folder that cannot be read", async () => {
    await whileShut(workspacesFolder, async () => {
      const failure = { code: "EACCES", syscall: "realpath" };
      await expect(registrationsOfWorkspace(repository, workspace)).rejects.toMatchObject(failure);
    });
  });
});
