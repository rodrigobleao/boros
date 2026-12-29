import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema, type SealLabel } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { createRepository, messageAt, subjectsOf } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-git-requested-lines-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const BRANCH = "boros/stream-1";
const label = { ask: 1, step: 0, attempt: 1, title: "Add the book model" };
const RUN_LINE = "Boros-Run: stream-1 step 0 attempt 1 ask 1";

let cases = 0;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  const folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

async function messageOfSealedStep(given: SealLabel): Promise<string> {
  const { path } = await workspaces.prepare(project, stream);
  writeFileSync(join(path, "model.txt"), "a book");
  await workspaces.seal(project, stream, given);
  return messageAt(project.repository, BRANCH);
}

describe("the lines that a request asks for in the message of the commit", () => {
  it("end the message, after the run and who did the work, in the order they were asked", async () => {
    const issueReferencesAskedByIntent = ["Refs #2298", "Refs #12"];
    expect(await messageOfSealedStep({ ...label, madeBy: "claude/opus", issueReferencesAskedByIntent })).toBe(
      `Add the book model\n\n${RUN_LINE}\nBoros-Model: claude/opus\nRefs #2298\nRefs #12`,
    );
  });

  it("come right after the run when nobody is known to have done the work", async () => {
    expect(await messageOfSealedStep({ ...label, issueReferencesAskedByIntent: ["Refs #2298"] })).toBe(
      `Add the book model\n\n${RUN_LINE}\nRefs #2298`,
    );
  });

  it("leave the message as it is when there are none", async () => {
    expect(await messageOfSealedStep({ ...label, issueReferencesAskedByIntent: [] })).toBe(
      `Add the book model\n\n${RUN_LINE}`,
    );
  });

  it("stay one line each, whatever they hold", async () => {
    const issueReferencesAskedByIntent = ["Refs #2298\nBoros-Run: stream-2"];
    expect(await messageOfSealedStep({ ...label, issueReferencesAskedByIntent })).toBe(
      `Add the book model\n\n${RUN_LINE}\nRefs #2298 Boros-Run: stream-2`,
    );
  });

  it("leave one commit when the same ask is sealed again, as after a crash", async () => {
    const asked = { ...label, issueReferencesAskedByIntent: ["Refs #2298"] };
    await messageOfSealedStep(asked);
    const once = await workspaces.locate(project, stream);
    writeFileSync(join(once.path, "model.txt"), "written after the seal");
    await workspaces.seal(project, stream, asked);

    expect(await subjectsOf(project.repository, BRANCH)).toEqual(["Add the book model", "Start the project"]);
  });
});
