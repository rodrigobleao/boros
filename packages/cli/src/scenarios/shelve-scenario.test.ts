import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Application, streamOf } from "@boros/application";
import { InstantSchema, MS_PER_DAY, StreamIdSchema } from "@boros/kernel";
import { git } from "@boros/workspace-git";
import { commitAt, fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { submit, tell, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { Shelvings } from "../service/shelvings.ts";
import { installTestProject, requestOf, type TestInstallation } from "../testing/installation.ts";

/** This test runs real git, a real database and real processes. It may take several seconds. */
const TIMEOUT_MS = 60_000;

/** A change of the highest tier under the default policy, which lets in up to T2: a file of secrets. */
const SETTINGS = { title: "Add the settings of production", path: ".env.production", content: "TOKEN=abc\n" };

const secret = StreamIdSchema.parse("secret");
const SHELF = "refs/boros/shelved/boros/secret";

let installed: TestInstallation;
let app: Application;
beforeEach(async () => {
  installed = await installTestProject();
  app = compose({ ...installed, settings: installed.settings });
});
afterEach(async () => {
  await app.store.close();
  installed.remove();
});

/** The same boros, as it would be so many days from now. */
function daysLater(days: number): Application {
  return { ...app, clock: { now: () => InstantSchema.parse(Date.now() + days * MS_PER_DAY) } };
}

const statusOf = async () => (await streamOf(app, installed.project, secret))?.state.status;
const shelved = async () => (await git(installed.project.repository, ["rev-parse", SHELF])).ok;

describe("a stream that waits for days to be let into the trunk", () => {
  it(
    "gives the folder of its workspace back, with what a run left there, and enters the trunk when it is let in",
    async () => {
      const { project, dataDir } = installed;
      const folder = join(dataDir, "workspaces", secret);
      await submit(app, project, requestOf(secret, SETTINGS));
      await work(app, dataDir);
      expect(await streamOf(app, project, secret)).toMatchObject({
        state: { status: "parked", reason: "needs_authorization" },
      });
      const kept = await commitAt(project.repository, "boros/secret");
      // What someone left in the folder since, which no commit holds.
      writeFileSync(join(folder, "notes.txt"), "left since\n");

      await new Shelvings(daysLater(2)).shelve();
      expect([existsSync(folder), await shelved()]).toEqual([true, false]);
      await new Shelvings(daysLater(4)).shelve();
      expect([existsSync(folder), await shelved()]).toEqual([false, true]);
      expect(await fileAt(project.repository, SHELF, "notes.txt")).toBe("left since");
      expect(await commitAt(project.repository, "boros/secret")).toBe(kept);

      // The folder comes back for whoever needs it, as it was.
      const { path } = await app.workspaces.locate(project, secret);
      expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("left since\n");
      expect(readFileSync(join(path, ".env.production"), "utf8")).toBe("TOKEN=abc\n");
      await new Shelvings(daysLater(4)).shelve();
      expect([existsSync(folder), await shelved()]).toEqual([false, true]);

      expect(await tell(app, project, secret, { type: "AuthorizeStream" })).toMatchObject({
        kind: "accepted",
      });
      await work(app, dataDir);
      expect(await statusOf()).toBe("merged");
      expect(await commitAt(project.repository, "main")).toBe(kept);
      expect(await fileAt(project.repository, "main", ".env.production")).toBe("TOKEN=abc");
      expect([existsSync(folder), await shelved()]).toEqual([false, false]);
    },
    TIMEOUT_MS,
  );
});
