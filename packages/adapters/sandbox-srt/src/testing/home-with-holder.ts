import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Isolation, IsolationSchema } from "@boros/application";
import { z } from "zod";
import type { KnownBeforeAnyCommand } from "../held-paths.ts";
import { type RoundToHold, sandboxFor } from "../sandbox.ts";

const PathsSchema = z.array(z.string());
const SettingsSchema = z.object({
  filesystem: z.object({
    denyRead: PathsSchema,
    allowRead: PathsSchema,
    allowWrite: PathsSchema,
    denyWrite: PathsSchema,
  }),
});

export function makeHomeWithHolder() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-held-paths-")));
  const home = join(root, "home");
  const workspaces = join(home, "workspaces");
  const workspace = join(workspaces, "stream-1");
  const cache = join(home, "cache");
  const elsewhere = join(home, "elsewhere");
  const repository = join(home, "shop.git");
  for (const folder of [workspace, cache, elsewhere, repository]) mkdirSync(folder, { recursive: true });
  const job = join(home, "jobs", "job-1");

  function holderOf(paths: Partial<Isolation>, known?: KnownBeforeAnyCommand) {
    const isolation = { ...IsolationSchema.parse({}), ...paths };
    const hold = sandboxFor(isolation, home, "darwin", {
      places: { [workspaces]: workspaces },
      foldersRelativePathsStartIn: [process.cwd(), join(workspaces, "any-stream")],
      ...known,
    });
    const startNext = (round: Partial<RoundToHold> = {}, cwd = workspace) => {
      const spec = { program: "/usr/bin/true", args: [], cwd, env: {}, timeoutMs: 1_000 };
      hold({ repository, ...round })(spec, job).makeFolderReady?.();
      return SettingsSchema.parse(JSON.parse(readFileSync(join(job, "sandbox.json"), "utf8"))).filesystem;
    };
    return { job, startNext };
  }

  function putLinkInPlaceOf(path: string, target = elsewhere): void {
    rmSync(path, { recursive: true, force: true });
    symlinkSync(target, path);
  }

  return { root, home, workspace, cache, elsewhere, repository, holderOf, putLinkInPlaceOf };
}

export function movedInPolicy(named: string, place: string): string {
  return `${named}: put the folder back at ${place}, or, if you moved it, name its real path in the policy and start boros again. It no longer leads there, as it did when boros started, so no command is started.`;
}
