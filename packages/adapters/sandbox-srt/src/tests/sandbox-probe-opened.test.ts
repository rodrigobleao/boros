import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { IsolationSchema } from "@boros/application";
import { afterAll, describe, expect, it } from "vitest";
import { type AskedJob, JOBS_OF_THE_PROBE, probePlayed } from "../testing/played-probe.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-sandbox-probe-opened-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let scratches = 0;
const newScratch = () => join(root, `not-made-yet-${++scratches}`, "scratch");

const jobsAsked = (asked: readonly AskedJob[]) => asked.map(({ dir }) => basename(dir));

describe("a fence that the policy opens where the probe stands", () => {
  const PLATFORMS = ["darwin", "linux"] as const;
  const EACH_TRIED = [...JOBS_OF_THE_PROBE];

  async function fencesOpenedAt(
    scratch: string,
    platform: NodeJS.Platform,
    opening: Partial<Record<"readablePaths" | "writablePaths", string[]>> & { localPorts?: boolean },
  ) {
    const { asked, probe } = await probePlayed(scratch, IsolationSchema.parse(opening), { platform });
    if (probe.kind !== "made") throw new Error(probe.why);
    const opened = Object.entries(probe.fences).flatMap(([fence, { kind }]) =>
      kind === "opened-by-policy" ? [fence] : [],
    );
    return { opened, asked: jobsAsked(asked) };
  }

  it("is the connection on macOS, when the policy opens the ports of the machine, and is not tried", async () => {
    expect(await fencesOpenedAt(newScratch(), "darwin", { localPorts: true })).toEqual({
      opened: ["connect"],
      asked: ["node", "git", "read-home", "write-outside", "write-repository"],
    });
  });

  it("is no connection on Linux, where a sandbox has a network of its own whatever the policy says", async () => {
    expect(await fencesOpenedAt(newScratch(), "linux", { localPorts: true })).toEqual({
      opened: [],
      asked: EACH_TRIED,
    });
  });

  it("goes by the system of this machine when none is named", async () => {
    const handed = IsolationSchema.parse({ localPorts: true });
    const { asked } = await probePlayed(newScratch(), handed);
    expect(jobsAsked(asked).includes("connect")).toBe(process.platform === "linux");
  });

  it.each(PLATFORMS)(
    "is the read alone on %s, when a path opened to read holds the probe",
    async (platform) => {
      const scratch = newScratch();
      expect(await fencesOpenedAt(scratch, platform, { readablePaths: [root, dirname(scratch)] })).toEqual({
        opened: ["read-home"],
        asked: ["node", "git", "write-outside", "write-repository", "connect"],
      });
    },
  );

  it.each(PLATFORMS)(
    "is the read and the write outside the workspace on %s, and never the repository, when a path opened to write holds the probe",
    async (platform) => {
      const scratch = newScratch();
      expect(await fencesOpenedAt(scratch, platform, { writablePaths: [scratch] })).toEqual({
        opened: ["read-home", "write-outside"],
        asked: ["node", "git", "write-repository", "connect"],
      });
    },
  );

  it.each([
    { opening: "to read", reads: true, writes: false, keys: { "read-home": "readablePaths" } },
    {
      opening: "to write",
      reads: false,
      writes: true,
      keys: { "read-home": "writablePaths", "write-outside": "writablePaths" },
    },
    {
      opening: "to read and to write",
      reads: true,
      writes: true,
      keys: { "read-home": "writablePaths", "write-outside": "writablePaths" },
    },
  ])("is told with the key of the policy that opens it, when a path is opened $opening", async (opened) => {
    const scratch = newScratch();
    const handed = IsolationSchema.parse({
      readablePaths: opened.reads ? [scratch] : [],
      writablePaths: opened.writes ? [scratch] : [],
      localPorts: true,
    });
    const { probe } = await probePlayed(scratch, handed, { platform: "darwin" });
    if (probe.kind !== "made") throw new Error(probe.why);
    const told = Object.entries(probe.fences).flatMap(([fence, outcome]) =>
      outcome.kind === "opened-by-policy" ? [[fence, outcome.key]] : [],
    );
    expect(Object.fromEntries(told)).toEqual({ ...opened.keys, connect: "localPorts" });
  });

  it("is found through a link, at the root of the machine and at the home of the probe itself", async () => {
    const scratch = newScratch();
    mkdirSync(scratch, { recursive: true });
    const link = join(root, "link-to-scratch");
    symlinkSync(scratch, link);
    const opened = ["read-home"];
    for (const path of [link, "/", join(scratch, "probed-home"), `${scratch}/`])
      expect((await fencesOpenedAt(scratch, "darwin", { readablePaths: [path] })).opened, path).toEqual(
        opened,
      );
    expect((await fencesOpenedAt(link, "darwin", { readablePaths: [scratch] })).opened).toEqual(opened);
  });

  it("is none when the paths of the policy are beside the probe, inside its home or not there", async () => {
    const scratch = newScratch();
    const beside = join(scratch, "probed");
    mkdirSync(beside, { recursive: true });
    const paths = [beside, join(scratch, "not-there"), join(scratch, "probed-home", "workspace")];
    expect(await fencesOpenedAt(scratch, "darwin", { readablePaths: paths, writablePaths: paths })).toEqual({
      opened: [],
      asked: EACH_TRIED,
    });
  });
});

describe("a probe that stands where the policy lets nothing be read", () => {
  it.each(["darwin", "linux"] as const)(
    "could not be made on %s, says which path holds it, and runs nothing",
    async (platform) => {
      const scratch = newScratch();
      const elsewhere = join(root, "elsewhere");
      const denied = dirname(scratch);
      const handed = IsolationSchema.parse({ deniedReadPaths: [elsewhere, denied] });
      const { asked, probe } = await probePlayed(scratch, handed, { platform });
      expect(probe).toEqual({
        kind: "could-not-be-made",
        why: `The probe stands in ${join(scratch, "probed-home")}, and the policy lets nothing be read in ${denied}, which holds it.`,
      });
      expect(asked).toEqual([]);
    },
  );
});
