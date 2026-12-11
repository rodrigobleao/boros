import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../test/temp";
import { lsRemoteTags } from "./release-status";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

/** A clone whose bare origin holds the tag `v0.1.0`. */
function tagged(): { code: string; root: string } {
  const root = tempDir("release-status");
  const remote = join(root, "origin.git");
  const code = join(root, "code");
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  git(root, "init", "-q", "-b", "main", code);
  git(code, "remote", "add", "origin", remote);
  git(code, "commit", "-q", "--allow-empty", "-m", "init");
  git(code, "tag", "v0.1.0");
  git(code, "push", "-q", "origin", "main", "v0.1.0");
  return { code, root };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("lsRemoteTags", () => {
  it("lists origin's release tags", async () => {
    const { code } = tagged();
    expect(await lsRemoteTags(code)).toEqual(["v0.1.0"]);
  });

  it("gives up on an origin that never answers, killing what git started (FIX-223)", async () => {
    const { code, root } = tagged();
    const pidFile = join(root, "server.pid");
    const hang = join(root, "hang.sh");
    writeFileSync(hang, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 30\n`);
    chmodSync(hang, 0o755);
    git(code, "config", "remote.origin.uploadpack", hang);
    const started = Date.now();
    expect(await lsRemoteTags(code, 500)).toBeNull();
    expect(Date.now() - started).toBeLessThan(10_000);
    await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true));
    const server = Number(readFileSync(pidFile, "utf8").trim());
    await vi.waitFor(() => expect(alive(server)).toBe(false), { timeout: 5_000 });
  });
});
