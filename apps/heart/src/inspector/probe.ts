import { open, stat } from "node:fs/promises";
import { execa } from "execa";
import { freeDiskGbAt } from "../scheduler/environment";

/**
 * What the machine-facing inspector tools read outside the heart's own state: free disk, the checkout's git refs and
 * the heart's log files. Tests give a fake; the heart gives `localProbe`. Every read is local: git is never asked to
 * reach a remote, so origin's refs are as last fetched.
 */
export interface MachineProbe {
  /** Free space, in GB, on the volume holding `path`; null when it cannot be read. */
  freeDiskGb(path: string): number | null;
  /** A git command's trimmed output in `dir`, or null when it fails. Only reads (rev-parse, rev-list) are asked. */
  git(dir: string, args: string[]): Promise<string | null>;
  /** The last `maxBytes` of a file as text, or null when the file does not exist. */
  tail(file: string, maxBytes: number): Promise<string | null>;
}

function code(e: unknown): unknown {
  return typeof e === "object" && e !== null && "code" in e ? e.code : undefined;
}

/** The real machine. */
export const localProbe: MachineProbe = {
  freeDiskGb: freeDiskGbAt,
  async git(dir, args) {
    const r = await execa("git", args, {
      cwd: dir,
      reject: false,
      timeout: 5_000,
      env: { GIT_TERMINAL_PROMPT: "0" },
    });
    return r.exitCode === 0 ? String(r.stdout).trim() : null;
  },
  async tail(file, maxBytes) {
    let size: number;
    try {
      size = (await stat(file)).size;
    } catch (e) {
      if (code(e) === "ENOENT") return null;
      throw new Error(`cannot read ${file}: ${e instanceof Error ? e.message : String(e)}`);
    }
    const start = Math.max(0, size - maxBytes);
    const handle = await open(file, "r");
    try {
      const buffer = Buffer.alloc(size - start);
      await handle.read(buffer, 0, buffer.length, start);
      return buffer.toString("utf8");
    } finally {
      await handle.close();
    }
  },
};
