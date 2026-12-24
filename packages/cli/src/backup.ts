import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { logOf, type ProjectConfig } from "@boros/application";
import { type Instant, ProjectIdSchema } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { git, gitOutput } from "@boros/workspace-git";
import { z } from "zod";
import { DATABASE_FILE, VERSION } from "./constants.ts";
import { makeDataFolder } from "./folders.ts";

/**
 * A backup is a folder with a copy of the database, one bundle of git for each repository, and a
 * list of what is there. It is made while boros works. What a run had not committed is not in it:
 * a backup holds what was recorded and what was committed.
 */

const MANIFEST_FILE = "backup.json";
const BUNDLE_SUFFIX = ".bundle";

/** The characters that part the folders of a path, on any system a backup may have been made on. */
const PATH_SEPARATORS = ["/", "\\"];

/** The names that stand for a folder and not for a file in it: the folder itself and the one above. */
const NAMES_OF_FOLDERS = [".", ".."];

/** Whether a name is the name of a file and nothing more, so that joined to a folder it stays inside it. */
function isBareFileName(name: string): boolean {
  return (
    name.length > 0 &&
    !NAMES_OF_FOLDERS.includes(name) &&
    !PATH_SEPARATORS.some((separator) => name.includes(separator))
  );
}

/** A file of a backup is named as it is in the folder of the backup: a list that names a path is refused. */
const BareFileNameSchema = z.string().refine(isBareFileName, {
  message: "a file of a backup is named by its bare file name, not by a path",
});

const FileSchema = z.object({ file: BareFileNameSchema, sha256: z.string().regex(/^[0-9a-f]{64}$/) });

export const ManifestSchema = z.object({
  boros: z.string(),
  madeAt: z.string(),
  database: FileSchema,
  repositories: z.array(FileSchema.extend({ project: ProjectIdSchema })),
  streams: z.number().int().nonnegative(),
  events: z.number().int().nonnegative(),
});
export type Manifest = z.infer<typeof ManifestSchema>;

function digestOf(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** How many streams and events a database holds, and whether every stream can still be read as a whole. */
async function contentsOf(
  database: string,
): Promise<{ streams: number; events: number; unreadable: string[] }> {
  const store = new SqliteStore(database);
  try {
    return await store.transaction(async (tx) => {
      const streams = await tx.streams();
      let events = 0;
      const unreadable: string[] = [];
      for (const stream of streams) {
        // A row that this program cannot read is found here and counted against its stream. Thrown,
        // it would keep the store that holds it from being backed up at all.
        const { history, state } = await logOf(tx, stream);
        events += history.length;
        if (state.status === "inconsistent") unreadable.push(stream);
      }
      return { streams: streams.length, events, unreadable };
    });
  } finally {
    store.close();
  }
}

/**
 * Makes a backup of the work of a data folder and of the repositories of its projects, in a new
 * folder. The list says it was made at `madeAt`, the time of the clock of the application.
 */
export async function backup(
  dataDir: string,
  projects: readonly ProjectConfig[],
  to: string,
  madeAt: Instant,
): Promise<Manifest> {
  if (existsSync(to) && readdirSync(to).length > 0) throw new Error(`The folder ${to} is not empty.`);
  mkdirSync(to, { recursive: true });
  const source = join(dataDir, DATABASE_FILE);
  if (!existsSync(source)) throw new Error(`There is no database in ${dataDir}.`);
  const live = new SqliteStore(source);
  try {
    await live.backupTo(join(to, DATABASE_FILE));
  } finally {
    live.close();
  }
  const repositories = [];
  for (const project of projects) {
    const file = `${project.id}${BUNDLE_SUFFIX}`;
    await gitOutput(project.repository, ["bundle", "create", "--quiet", join(to, file), "--all"]);
    repositories.push({ project: project.id, file, sha256: digestOf(join(to, file)) });
  }
  const { streams, events } = await contentsOf(join(to, DATABASE_FILE));
  const manifest: Manifest = {
    boros: VERSION,
    madeAt: new Date(madeAt).toISOString(),
    database: { file: DATABASE_FILE, sha256: digestOf(join(to, DATABASE_FILE)) },
    repositories,
    streams,
    events,
  };
  writeFileSync(join(to, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export type Rehearsal = {
  readonly streams: number;
  readonly events: number;
  /** How many streams the backup says reached the trunk, and were found there. */
  readonly merged: number;
  /** Everything that would make a restore of this backup wrong. Empty when the backup is good. */
  readonly problems: readonly string[];
};

/** The list of a backup, refused before any of its names is joined to a folder when it is not one that boros writes. */
export function manifestIn(from: string): Manifest {
  const file = join(from, MANIFEST_FILE);
  // unobservable: encoding: JSON.parse turns a Buffer into the same text, so "utf8" changes nothing here.
  const written = readFileSync(file, "utf8");
  const listed = ManifestSchema.safeParse(JSON.parse(written));
  if (listed.success) return listed.data;
  throw new Error(`The list of the backup in ${from} is refused:\n${z.prettifyError(listed.error)}`);
}

/** The files of a backup whose content is not what the list says. */
function damaged(from: string, manifest: Manifest): string[] {
  return [manifest.database, ...manifest.repositories]
    .filter(({ file, sha256 }) => !existsSync(join(from, file)) || digestOf(join(from, file)) !== sha256)
    .map(({ file }) => `The file ${file} is missing or is not the one that was backed up.`);
}

/** The streams of a database that reached the trunk, each with its project and the commit that holds it. */
async function mergedIn(database: string): Promise<{ stream: string; project: string; commit: string }[]> {
  const store = new SqliteStore(database);
  try {
    return await store.transaction(async (tx) => {
      const merged = [];
      for (const stream of await tx.streams()) {
        const { history, state } = await logOf(tx, stream);
        const project = history[0]?.meta.project;
        if (state.status === "merged" && project) merged.push({ stream, project, commit: state.commit });
      }
      return merged;
    });
  } finally {
    store.close();
  }
}

/**
 * Restores a backup into a scratch folder and checks it as a whole: the files are the ones that
 * were backed up, this program reads the database, every stream can be replayed, and every stream
 * that the database says is in the trunk is in the trunk of the restored repository.
 */
export async function rehearse(from: string, trunks: Readonly<Record<string, string>>): Promise<Rehearsal> {
  const manifest = manifestIn(from);
  const problems = damaged(from, manifest);
  if (problems.length > 0) return { streams: 0, events: 0, merged: 0, problems };
  const scratch = mkdtempSync(join(tmpdir(), "boros-rehearsal-"));
  try {
    const database = join(scratch, DATABASE_FILE);
    copyFileSync(join(from, DATABASE_FILE), database);
    const { streams, events, unreadable } = await contentsOf(database);
    problems.push(...unreadable.map((stream) => `The events of the stream ${stream} cannot be replayed.`));
    if (streams !== manifest.streams || events !== manifest.events) {
      problems.push(
        `The database holds ${streams} streams and ${events} events, and the list says ${manifest.streams} and ${manifest.events}.`,
      );
    }
    let found = 0;
    const merged = await mergedIn(database);
    for (const { project, file } of manifest.repositories) {
      const repository = join(scratch, `${project}.git`);
      const cloned = await git(scratch, ["clone", "--quiet", "--bare", join(from, file), repository]);
      if (!cloned.ok) {
        problems.push(`The repository of ${project} cannot be restored: ${cloned.output}`);
        continue;
      }
      const trunk = trunks[project] ?? "main";
      for (const { stream, commit } of merged.filter((each) => each.project === project)) {
        const inTrunk = await git(repository, ["merge-base", "--is-ancestor", commit, trunk]);
        if (inTrunk.ok) found += 1;
        else
          problems.push(
            `The stream ${stream} is merged at ${commit}, which is not in the trunk of the restored repository.`,
          );
      }
    }
    return { streams, events, merged: found, problems };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Puts a backup in place: the database in the data folder and each repository that it holds where
 * its project says. A project whose repository it does not hold, as in the backups that boros takes
 * of its database alone, keeps the repository that is there. Nothing is overwritten, and a backup
 * that does not pass its rehearsal is not restored.
 */
export async function restore(
  from: string,
  dataDir: string,
  projects: readonly ProjectConfig[],
): Promise<Rehearsal> {
  const manifest = manifestIn(from);
  const database = join(dataDir, DATABASE_FILE);
  if (existsSync(database)) throw new Error(`There is already a database in ${dataDir}.`);
  const bundled = projects.filter((project) =>
    manifest.repositories.some((each) => each.project === project.id),
  );
  for (const project of projects) {
    const held = bundled.includes(project);
    if (held && existsSync(project.repository))
      throw new Error(`There is already something at ${project.repository}.`);
    if (!held && !existsSync(project.repository)) {
      throw new Error(
        `The backup holds no repository for the project ${project.id}, and there is none at ${project.repository}: put it back first, from the remote of the project.`,
      );
    }
  }
  const trunks = Object.fromEntries(projects.map((project) => [project.id, project.trunk]));
  const rehearsal = await rehearse(from, trunks);
  if (rehearsal.problems.length > 0) return rehearsal;
  makeDataFolder(dataDir);
  copyFileSync(join(from, DATABASE_FILE), database);
  for (const project of bundled) {
    const bundle = join(from, `${project.id}${BUNDLE_SUFFIX}`);
    await gitOutput(dataDir, ["clone", "--quiet", "--bare", bundle, project.repository]);
    // The bundle was where the repository came from, not a place it should ever fetch from again.
    await gitOutput(project.repository, ["remote", "remove", "origin"]);
  }
  return rehearsal;
}
