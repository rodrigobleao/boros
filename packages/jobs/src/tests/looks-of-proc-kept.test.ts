import { beforeEach, describe, expect, it, vi } from "vitest";
import { LONGEST_TEXT_OF_LOOK_CHARS } from "../constants.ts";
import { looksKeptInFolder } from "../looks-kept.ts";
import { jobOnMachineInMemory, LEADER } from "../testing/machine-in-memory.ts";
import { inspectJob } from "../where-job-is.ts";

type Told = { readonly stat: string } | { readonly code: string };

const proc: { told: Told[] } = vi.hoisted(() => ({ told: [] }));

vi.mock("node:fs", async (actual) => {
  const real = await actual<typeof import("node:fs")>();
  return {
    ...real,
    existsSync: (path: string) => path === "/proc/self/stat" || real.existsSync(path),
    readFileSync: (path: string, encoding: "utf8") => {
      if (!path.startsWith("/proc/")) return real.readFileSync(path, encoding);
      const next = proc.told.shift() ?? { code: "ENOENT" };
      if ("stat" in next) return next.stat;
      throw Object.assign(new Error(`${next.code}: ${path}`), { code: next.code });
    },
  };
});
vi.mock("node:timers/promises", async () => ({
  setTimeout: (await import("../testing/machine-in-memory.ts")).sleep,
}));

const HAS_NONE = { kind: "proc_has_none", why: `Error: ENOENT: /proc/${LEADER}/stat` };
const LONGEST = "a".repeat(LONGEST_TEXT_OF_LOOK_CHARS);
const OF_ANOTHER = `${LEADER} (node) S 1 100 100 0 -1 4194560 2000 0 0 0 10 5 0 0 20 0 11 0 777 123456789`;

const job = jobOnMachineInMemory();
beforeEach(() => {
  proc.told = [];
});

describe("what is kept of an answer of /proc", () => {
  it.each([
    { what: "that no such process is there", told: { code: "ESRCH" }, kept: "proc_has_none" },
    { what: "that its file may not be read", told: { code: "EACCES" }, kept: "proc_not_read" },
  ])("is why, when it says $what", async ({ told, kept }) => {
    proc.told = [{ code: "ENOENT" }, told];
    expect(await inspectJob(job.dir)).toEqual({ state: "lost" });
    const [{ looks = [] } = {}] = looksKeptInFolder(job.dir);
    const why = `Error: ${told.code}: /proc/${LEADER}/stat`;
    expect(looks.slice(0, 2).map(({ answer }) => answer)).toEqual([HAS_NONE, { kind: kept, why }]);
  });

  it.each([
    { what: "of another program with its number", stat: OF_ANOTHER, kept: OF_ANOTHER },
    { what: "that says nothing", stat: "", kept: "" },
    { what: "that is longer than the bound", stat: `${LONGEST}b`, kept: LONGEST },
  ])("is the text of the file $what", async ({ stat, kept }) => {
    proc.told = [{ code: "ENOENT" }, { stat }];
    expect(await inspectJob(job.dir)).toEqual({ state: "lost" });
    expect(looksKeptInFolder(job.dir)[0]?.looks[1]?.answer).toEqual({ kind: "proc_read", stat: kept });
  });
});
