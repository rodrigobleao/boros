import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Git } from "../git";
import { replacesSupervisor, runtimeImports, supervisorModules } from "./supervisor-change";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/**
 * A boros checkout whose protocol file declares OLDEST_PROTOCOL = `oldest`, with `files` besides; `commit` changes a
 * file (to `content` when given).
 */
function repo(oldest: number, files: Record<string, string> = {}) {
  const dir = tempDir("supervisor-change");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@t");
  const write = (file: string, content: string) => {
    mkdirSync(join(dir, dirname(file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  };
  write(
    "apps/supervisor/src/protocol.ts",
    `export const PROTOCOL_VERSION = ${oldest};\nexport const OLDEST_PROTOCOL = ${oldest};\n`,
  );
  write("README.md", "# boros\n");
  for (const [file, content] of Object.entries(files)) write(file, content);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  const from = git(dir, "rev-parse", "HEAD");
  const commit = (file: string, content?: string) => {
    write(file, content ?? `${file} ${Date.now()}\n`);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", `change ${file}`);
    return git(dir, "rev-parse", "HEAD");
  };
  return { git: new Git(dir), from, commit };
}

const speaks = (protocol: number) => async () => protocol;

describe("whether a self-update replaces the session supervisor (ADR 0052)", { timeout: 30_000 }, () => {
  it("does not for a change to the heart alone", async () => {
    const r = repo(1);
    const to = r.commit("apps/heart/src/scheduler/next.ts");
    expect(await replacesSupervisor(r.git, r.from, to, speaks(1))).toBe(false);
  });

  it("does for a change to the supervisor's code", async () => {
    const r = repo(1);
    const to = r.commit("apps/supervisor/src/host.ts");
    expect(await replacesSupervisor(r.git, r.from, to, speaks(1))).toBe(true);
  });

  it("does for a change to a runtime adapter the supervisor hosts", async () => {
    const r = repo(1);
    const to = r.commit("apps/heart/src/runtimes/claude.ts");
    expect(await replacesSupervisor(r.git, r.from, to, speaks(1))).toBe(true);
  });

  it("does for a change of the protocol", async () => {
    const r = repo(1);
    const to = r.commit("apps/supervisor/src/protocol.ts");
    expect(await replacesSupervisor(r.git, r.from, to, speaks(1))).toBe(true);
  });

  it("does for a change of dependencies: their install replaces node_modules under the running supervisor", async () => {
    const lock = repo(1);
    expect(await replacesSupervisor(lock.git, lock.from, lock.commit("pnpm-lock.yaml"), speaks(1))).toBe(
      true,
    );
    const manifest = repo(1);
    const to = manifest.commit("apps/heart/package.json");
    expect(await replacesSupervisor(manifest.git, manifest.from, to, speaks(1))).toBe(true);
  });

  it("does not for a change to the supervisor's tests only", async () => {
    const r = repo(1);
    const to = r.commit("apps/supervisor/src/host.test.ts");
    expect(await replacesSupervisor(r.git, r.from, to, speaks(1))).toBe(false);
  });

  it("does when the new heart no longer speaks the running supervisor's protocol", async () => {
    const r = repo(2);
    const to = r.commit("apps/heart/src/scheduler/next.ts");
    expect(await replacesSupervisor(r.git, r.from, to, speaks(1))).toBe(true);
    expect(await replacesSupervisor(r.git, r.from, to, speaks(2))).toBe(false);
  });

  it("does not when no supervisor answers: no session runs there", async () => {
    const r = repo(2);
    const to = r.commit("apps/heart/src/scheduler/next.ts");
    const none = async (): Promise<number> => {
      throw new Error("no supervisor");
    };
    expect(await replacesSupervisor(r.git, r.from, to, none)).toBe(false);
  });
});

/** A supervisor entry that loads the sandbox policy and shared schemas, and only the types of the heart's settings. */
const ENTRY = {
  "apps/heart/src/runtimes/supervisor-process.ts": [
    'import { Effort } from "@boros/shared";',
    'import type { Settings } from "../settings/types";',
    'import { buildPolicy } from "../sandbox/policy";',
    "",
  ].join("\n"),
  "apps/heart/src/sandbox/policy.ts":
    'import { home } from "../volume/home";\nexport const buildPolicy = home;\n',
  "apps/heart/src/volume/home.ts": "export const home = 1;\n",
  "apps/heart/src/settings/types.ts": "export type Settings = { a: number };\n",
  "packages/shared/package.json": JSON.stringify({
    name: "@boros/shared",
    exports: { ".": "./src/index.ts" },
  }),
  "packages/shared/src/index.ts": 'export * from "./domain";\n',
  "packages/shared/src/domain.ts": 'export const Effort = ["low"];\n',
};

describe("the modules the session supervisor loads", { timeout: 30_000 }, () => {
  it("replaces the supervisor when a module its runtimes import changes, however deep", async () => {
    const r = repo(1, ENTRY);
    expect(
      await replacesSupervisor(r.git, r.from, r.commit("apps/heart/src/volume/home.ts"), speaks(1)),
    ).toBe(true);
  });

  it("replaces the supervisor when a shared schema it loads changes", async () => {
    const r = repo(1, ENTRY);
    const to = r.commit("packages/shared/src/domain.ts", 'export const Effort = ["low", "max"];\n');
    expect(await replacesSupervisor(r.git, r.from, to, speaks(1))).toBe(true);
  });

  it("does not for a module it imports only types from: types are erased at run time", async () => {
    const r = repo(1, ENTRY);
    const to = r.commit("apps/heart/src/settings/types.ts");
    expect(await replacesSupervisor(r.git, r.from, to, speaks(1))).toBe(false);
  });

  it("reads run-time imports, never type-only ones", () => {
    const source = [
      'import { a } from "./a";',
      'import type { B } from "./b";',
      'import "./c";',
      'export { d } from "./d";',
      'export type { E } from "./e";',
      'export * from "./f";',
      'const g = await import("./g");',
      'export const h = "./h";',
    ].join("\n");
    expect(runtimeImports(source)).toEqual(["./a", "./c", "./d", "./f", "./g"]);
  });

  it("finds, in this repository, the modules it loads outside its own folders", async () => {
    const root = resolve(import.meta.dirname, "../../../..");
    const read = async (path: string) => {
      const file = join(root, path);
      return existsSync(file) ? readFileSync(file, "utf8") : null;
    };
    const modules = await supervisorModules(read);
    for (const file of [
      "packages/shared/src/index.ts",
      "apps/heart/src/sandbox/policy.ts",
      "apps/heart/src/settings/store.ts",
      "apps/heart/src/inspector/registry.ts",
      "apps/heart/src/volume/home.ts",
    ])
      expect(modules, file).toContain(file);
  });
});
