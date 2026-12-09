import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Card, Project } from "@boros/shared";
import { tempDir } from "../../test/temp";
import { MemoryBackend } from "../core/backend";
import type { CaseSource } from "./extract";

/** Test fixture: a project in a temporary git repository, its cards in memory, and a temporary eval suite. */

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" })
    .toString()
    .trim();

export function card(id: string, extra: Partial<Card> = {}): Card {
  return {
    id,
    title: `Feature ${id}`,
    project: "app",
    repo: "app",
    type: "feat",
    risk: "medium",
    status: "done",
    version: "v1",
    priorityCritical: false,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: ["src/**"],
    tokenBudget: 1000,
    acceptance: [`${id} works`],
    description: `Build ${id}.`,
    createdAt: "2026-01-01T00:00:00Z",
    references: [],
    ...extra,
  };
}

type Files = Record<string, string | Buffer | null>;

export interface ProjectFixture {
  repo: string;
  project: Project;
  backend: MemoryBackend;
  evalsDir: string;
  source: CaseSource;
  add: (c: Card) => Promise<void>;
  /** One commit on main, as a squash merge leaves it (null deletes a file); returns its sha. */
  commit: (subject: string, files: Files) => string;
  /** A done card whose merge adds a feature and its test. */
  merged: (id: string, extra?: Partial<Card>) => Promise<string>;
}

export function setupProject(): ProjectFixture {
  const root = tempDir("eval-cases");
  const repo = join(root, "app");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  const write = (files: Files) => {
    for (const [path, content] of Object.entries(files)) {
      if (content === null) rmSync(join(repo, path));
      else {
        mkdirSync(dirname(join(repo, path)), { recursive: true });
        writeFileSync(join(repo, path), content);
      }
    }
  };
  const commit = (subject: string, files: Files): string => {
    write(files);
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", subject);
    return git(repo, "rev-parse", "HEAD");
  };
  commit("chore: init", { "README.md": "# app\n" });

  const project: Project = {
    slug: "app",
    name: "app",
    repos: [{ name: "app", path: repo, github: "me/app" }],
  };
  const backend = new MemoryBackend();
  const evalsDir = join(root, "boros-evals");
  const source: CaseSource = { project, backend, evalsDir };
  const add = async (c: Card) => {
    await backend.createCard(project, c);
  };
  const merged = async (id: string, extra: Partial<Card> = {}): Promise<string> => {
    await add(card(id, extra));
    return commit(`feat(${id}): add it`, {
      [`src/${id}.ts`]: `export const value = "${id}";\n`,
      [`src/${id}.test.ts`]: `expect(secretValueOf("${id}")).toBe("hidden-${id}");\n`,
    });
  };
  return { repo, project, backend, evalsDir, source, add, commit, merged };
}
