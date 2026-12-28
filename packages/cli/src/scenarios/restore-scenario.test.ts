import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Application, streamOf } from "@boros/application";
import { EffectIdSchema, InstantSchema, MS_PER_DAY, StreamIdSchema } from "@boros/kernel";
import { gitOutput } from "@boros/workspace-git";
import { commitAt, fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import { backup, restore } from "../backups/backup.ts";
import { submit, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { Shelvings } from "../service/shelvings.ts";
import { installTestProject, requestOf, type TestInstallation } from "../testing/installation.ts";

const TIMEOUT_MS = 60_000;

const secret = StreamIdSchema.parse("secret");
const SETTINGS = { title: "Add the settings of production", path: ".env.production", content: "TOKEN=abc\n" };
const CANDIDATE = "refs/boros/candidate/boros/secret";
const SHELF = "refs/boros/shelved/boros/secret";

let installed: TestInstallation;
let app: Application;
beforeEach(async () => {
  installed = await installTestProject();
  app = compose(installed);
});
afterEach(async () => {
  await app.store.close();
  installed.remove();
});

const folderOfSecret = () => join(installed.dataDir, "workspaces", secret);

async function parkKeepCandidateThenShelve(): Promise<void> {
  const { project, dataDir } = installed;
  await submit(app, project, requestOf(secret, SETTINGS));
  await work(app, dataDir);
  expect(await streamOf(app, project, secret)).toMatchObject({
    state: { status: "parked", reason: "needs_authorization" },
  });
  writeFileSync(join(folderOfSecret(), "draft.txt"), "in the candidate\n");
  await app.workspaces.candidate(project, secret, EffectIdSchema.parse("round-of-gates"));
  writeFileSync(join(folderOfSecret(), "notes.txt"), "left since\n");
  const daysLater = InstantSchema.parse(Date.now() + 4 * MS_PER_DAY);
  await new Shelvings({ ...app, clock: { now: () => daysLater } }).shelve();
  expect(existsSync(folderOfSecret())).toBe(false);
}

const filesIn = async (name: string) =>
  (await gitOutput(installed.project.repository, ["ls-tree", "-r", "--name-only", name])).split("\n");

it(
  "a restore brings back the candidate that was kept and the workspace that was shelved",
  async () => {
    const { project, dataDir } = installed;
    await parkKeepCandidateThenShelve();
    expect(await filesIn("boros/secret")).not.toContain("draft.txt");
    expect(await filesIn(CANDIDATE)).not.toContain("notes.txt");
    const candidate = await commitAt(project.repository, CANDIDATE);
    const shelf = await commitAt(project.repository, SHELF);

    const copy = join(installed.folder, "backup");
    await backup(dataDir, [project], copy, app.clock.now());
    await app.store.close();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(project.repository, { recursive: true, force: true });
    expect((await restore(copy, dataDir, [project])).problems).toEqual([]);

    app = compose(installed);
    expect(await commitAt(project.repository, CANDIDATE)).toBe(candidate);
    expect(await fileAt(project.repository, CANDIDATE, "draft.txt")).toBe("in the candidate");
    expect(await commitAt(project.repository, SHELF)).toBe(shelf);
    const { path } = await app.workspaces.locate(project, secret);
    expect(path).toBe(folderOfSecret());
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("left since\n");
    expect(readFileSync(join(path, ".env.production"), "utf8")).toBe("TOKEN=abc\n");
  },
  TIMEOUT_MS,
);
