import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Git } from "../git";
import { replacesSupervisor } from "./supervisor-change";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** A boros checkout whose protocol file declares OLDEST_PROTOCOL = `oldest`; `commit` changes a file. */
function repo(oldest: number) {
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
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  const from = git(dir, "rev-parse", "HEAD");
  const commit = (file: string) => {
    write(file, `${file} ${Date.now()}\n`);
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
