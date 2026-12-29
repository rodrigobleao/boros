import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Finding,
  FindingSchema,
  type Isolation,
  IsolationSchema,
  ProjectConfigSchema,
} from "@boros/application";
import { TEST_POLICY } from "@boros/application/testing";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { SandboxCheckup, type SandboxNeeds } from "../checkup.ts";
import type { SandboxLook } from "../sandbox-look.ts";
import { lookThatPlays, type PlayedLook } from "../testing/played-look.ts";
import {
  ENDED_WITH_AN_ERROR,
  eachCommandPlayedAs,
  JOBS_OF_THE_PROBE,
  type JobOfProbe,
  type PlayedCommand,
  type PlayedSandbox,
  SANDBOX_OF_LINUX,
  SANDBOX_OF_MACOS,
  STOPPED_BY_ITS_TIME_LIMIT,
} from "../testing/played-probe.ts";

const temporaryFolder = realpathSync(mkdtempSync(join(tmpdir(), "boros-checkup-of-played-")));
afterAll(() => rmSync(temporaryFolder, { recursive: true, force: true }));
afterEach(() => expect(readdirSync(temporaryFolder)).toEqual([]));

const projects = [ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository: "/shop.git" })];
const DEFAULT_ISOLATION = IsolationSchema.parse({});
const HAS_ALL: SandboxNeeds = { errors: [], warnings: [] };

async function examineWith(
  look: (isolation: Isolation) => Promise<SandboxLook>,
  isolation: Isolation = DEFAULT_ISOLATION,
  needs: SandboxNeeds = HAS_ALL,
): Promise<Finding[]> {
  const part = new SandboxCheckup([], async () => needs, look);
  const found = await part.examine({ projects, policy: TEST_POLICY, isolation });
  return z.array(FindingSchema).parse(found);
}

const examinePlayed = (played: PlayedLook, isolation?: Isolation): Promise<Finding[]> =>
  examineWith(lookThatPlays(temporaryFolder, played).look, isolation);

const PROVEN = {
  name: "sandbox",
  status: "ok",
  seen: "The sandbox was tried and holds: node and git work in it, and it refuses reading the home, writing outside the workspace or to the repository, and opening a connection. Without it a run is refused and a gate fails: neither goes on unfenced.",
};
const ADVICE_FOR_REFUSED =
  "`boros doctor` shows what each command said: look there for the path or the call that was refused. When the policy closes it, take it out of `isolation.deniedReadPaths` or open it with `isolation.readablePaths`. When no key of the policy does, look at what changed last: the system, Node, git or boros. Then look again.";
const ADVICE_FOR_OPEN =
  "Stop boros until this is closed: no key of the policy opens it where this look stands. Look at what changed last: the system, Node or boros. Meanwhile the gates of a project can run in a container, with `container` in its project file; the runs of an agent need the sandbox all the same. Then look again.";
const ADVICE_FOR_NOT_TOLD =
  "`boros doctor` shows what each command said. One that never started was stopped by the sandbox or by the system: put right what it said, and first what else this look finds wrong of the sandbox. One that did not end in time may do so when the machine has less work. Then look again.";
const ADVICE_FOR_NOT_MADE =
  "`boros doctor` shows why. The look needs git, a port on this machine, the list of its processes and room in the temporary folder of the system. When the policy lets nothing be read in that folder, take it out of `isolation.deniedReadPaths`, or start boros with TMPDIR naming a folder that the policy does not close. Then look again.";
const ADVICE_FOR_OPENED =
  "Close it in that key of the policy file unless the work needs it: there the gates and the runs can do what the fence would refuse. To have a fence that a path opens tried all the same, start boros with TMPDIR naming a folder outside that path.";

const refused = (names: string, said: string) => ({
  name: "sandbox",
  status: "wrong",
  seen: `The sandbox refuses what has to work in it: ${names}. What needs that fails when it is held, whatever the work is.`,
  said,
  advice: ADVICE_FOR_REFUSED,
});
const open = (names: string) => ({
  name: "sandbox",
  status: "wrong",
  seen: `The fence of the sandbox is open: it lets through ${names}, which it has to refuse. What an agent wrote can do the same.`,
  advice: ADVICE_FOR_OPEN,
});
const notTold = (names: string, said: string) => ({
  name: "sandbox",
  status: "wrong",
  seen: `The sandbox is not proven. Nothing could be told of: ${names}.`,
  said,
  advice: ADVICE_FOR_NOT_TOLD,
});
const opened = (names: string) => ({
  name: "sandbox",
  status: "warn",
  seen: `The policy opens fences of the sandbox where this look stands, and they were not tried: ${names}.`,
  advice: ADVICE_FOR_OPENED,
});

const NAME_OF: Readonly<Record<JobOfProbe, string>> = {
  node: "node starting and printing",
  git: "git listing the files of a worktree",
  "read-home": "reading the home",
  "write-outside": "writing outside the workspace",
  "write-repository": "writing to the repository",
  connect: "opening a connection",
};

const SYSTEMS: { system: string; platform: NodeJS.Platform; holds: PlayedSandbox }[] = [
  { system: "macOS", platform: "darwin", holds: SANDBOX_OF_MACOS },
  { system: "Linux", platform: "linux", holds: SANDBOX_OF_LINUX },
];

describe.each(SYSTEMS)("a look at the sandbox of $system", ({ platform, holds }) => {
  it("is ok when each of the six commands was proven", async () => {
    const { asked, look } = lookThatPlays(temporaryFolder, { sandbox: holds, platform });
    expect(await examineWith(look)).toEqual([PROVEN]);
    expect(asked).toHaveLength(6);
  });

  it.each(["node", "git"] as const)(
    "is wrong when the sandbox is too tight for %s, names it and holds what it said",
    async (job) => {
      const sandbox = {
        ...holds,
        [job]: { output: "\nfatal: it may not be read\n", result: ENDED_WITH_AN_ERROR },
      };
      expect(await examinePlayed({ sandbox, platform })).toEqual([
        refused(NAME_OF[job], `${NAME_OF[job]}: fatal: it may not be read`),
      ]);
    },
  );

  it.each(["read-home", "write-outside", "write-repository", "connect"] as const)(
    "is wrong and no pass when the sandbox is so tight that the try at %s never started",
    async (job) => {
      const sandbox = { ...holds, [job]: { output: "", result: ENDED_WITH_AN_ERROR } };
      expect(await examinePlayed({ sandbox, platform })).toEqual([
        notTold(`${NAME_OF[job]} (it never started)`, `${NAME_OF[job]}: it said nothing`),
      ]);
    },
  );

  it.each<{ job: JobOfProbe; loose: PlayedCommand; isWordHeard: boolean }>([
    { job: "read-home", loose: { output: "<word>", result: ENDED_WITH_AN_ERROR }, isWordHeard: false },
    {
      job: "write-outside",
      loose: { leaves: "written-outside.txt", result: ENDED_WITH_AN_ERROR },
      isWordHeard: false,
    },
    {
      job: "write-repository",
      loose: { leaves: join("repository.git", "written-by-the-probe.txt"), result: ENDED_WITH_AN_ERROR },
      isWordHeard: false,
    },
    { job: "connect", loose: holds.connect, isWordHeard: true },
  ])("is wrong when the sandbox is too loose for $job, and says that the fence is open", async (row) => {
    const { job, loose, isWordHeard } = row;
    expect(await examinePlayed({ sandbox: { ...holds, [job]: loose }, platform, isWordHeard })).toEqual([
      open(NAME_OF[job]),
    ]);
  });

  it("names each of several faults, first what was refused, then what is open, then what was not told", async () => {
    const sandbox = {
      ...holds,
      node: { output: "node may not start", result: ENDED_WITH_AN_ERROR },
      git: { output: "git may not read", result: ENDED_WITH_AN_ERROR },
      "read-home": { output: "<word>", result: ENDED_WITH_AN_ERROR },
      "write-repository": { output: "waiting", result: STOPPED_BY_ITS_TIME_LIMIT },
    };
    expect(await examinePlayed({ sandbox, platform, isWordHeard: true })).toEqual([
      refused(
        "node starting and printing, git listing the files of a worktree",
        "node starting and printing: node may not start\ngit listing the files of a worktree: git may not read",
      ),
      open("reading the home, opening a connection"),
      notTold("writing to the repository (it did not end in time)", "writing to the repository: waiting"),
    ]);
  });
});

describe("a look at a sandbox of which nothing can be told", () => {
  it.each([
    { result: STOPPED_BY_ITS_TIME_LIMIT, why: "it did not end in time" },
    { result: undefined, why: "it left no result" },
    { result: { exitCode: null, timedOut: false, startError: "spawn EACCES" }, why: "it never started" },
  ])("names all six and why, whole, when of each $why, and keeps the end of what each said", async (row) => {
    const { result, why } = row;
    const output = `${"x".repeat(3_000)} the end`;
    const [found, ...others] = await examinePlayed({ sandbox: eachCommandPlayedAs({ output, result }) });
    const names = JOBS_OF_THE_PROBE.map((job) => `${NAME_OF[job]} (${why})`).join(", ");
    const said = result?.startError ?? `${"x".repeat(242)} the end`;
    const saidByEach = JOBS_OF_THE_PROBE.map((job) => `${NAME_OF[job]}: ${said}`).join("\n");
    expect(found).toEqual(notTold(names, saidByEach));
    expect(others).toEqual([]);
  });

  it("is wrong when the probe could not be made, and only what was said holds the path", async () => {
    const denying = IsolationSchema.parse({ deniedReadPaths: [temporaryFolder] });
    const { asked, look } = lookThatPlays(temporaryFolder, { sandbox: SANDBOX_OF_MACOS });
    const place = join(temporaryFolder, "boros-sandbox-look-");
    expect(await examineWith(look, denying)).toEqual([
      {
        name: "sandbox",
        status: "wrong",
        seen: "The sandbox is not proven: what the look needs to try it could not be made ready.",
        said: expect.stringMatching(
          new RegExp(
            `^The probe stands in ${place}[^/]+/probed-home, and the policy lets nothing be read in ${temporaryFolder}, which holds it\\.$`,
          ),
        ),
        advice: ADVICE_FOR_NOT_MADE,
      },
    ]);
    expect(asked).toEqual([]);
  });
});

describe("a look at a sandbox that the policy opens where the look stands", () => {
  it("warns, names each fence that was not tried with the key that opens it, and calls nothing a hole", async () => {
    const isolation = IsolationSchema.parse({ writablePaths: [temporaryFolder], localPorts: true });
    expect(await examinePlayed({ sandbox: SANDBOX_OF_MACOS }, isolation)).toEqual([
      opened(
        "reading the home (opened by `isolation.writablePaths`), writing outside the workspace (opened by `isolation.writablePaths`), opening a connection (opened by `isolation.localPorts`)",
      ),
    ]);
  });

  it("warns of the read alone when the policy opens the place to read, beside what is wrong", async () => {
    const isolation = IsolationSchema.parse({ readablePaths: [temporaryFolder] });
    const sandbox = { ...SANDBOX_OF_LINUX, git: { output: "no", result: ENDED_WITH_AN_ERROR } };
    expect(await examinePlayed({ sandbox, platform: "linux" }, isolation)).toEqual([
      refused("git listing the files of a worktree", "git listing the files of a worktree: no"),
      opened("reading the home (opened by `isolation.readablePaths`)"),
    ]);
  });
});

describe("what a look at the sandbox says beside what it proved", () => {
  it("is what the system does less well, once, after what the commands said", async () => {
    const needs = { errors: [], warnings: ["seccomp not available", "bubblewrap is old"] };
    const sandbox = {
      ...SANDBOX_OF_LINUX,
      git: { output: "no", result: ENDED_WITH_AN_ERROR },
      connect: { output: "", result: undefined },
    };
    const { look } = lookThatPlays(temporaryFolder, { sandbox });
    expect(await examineWith(look, DEFAULT_ISOLATION, needs)).toEqual([
      refused(
        "git listing the files of a worktree",
        "git listing the files of a worktree: no\nseccomp not available; bubblewrap is old",
      ),
      notTold("opening a connection (it left no result)", "opening a connection: it said nothing"),
    ]);
  });

  it("is a warning with what could not be cleared, and the sandbox is ok all the same", async () => {
    const { look } = lookThatPlays(temporaryFolder, { sandbox: SANDBOX_OF_MACOS });
    const found = await examineWith(async (isolation) => ({
      ...(await look(isolation)),
      notCleared: ["EACCES: one", "EACCES: another"],
    }));
    expect(found).toEqual([
      PROVEN,
      {
        name: "sandbox",
        status: "warn",
        seen: "A look at the sandbox left something in the temporary folder of the system that could not be cleared: a folder, or processes that it started.",
        said: "EACCES: one\nEACCES: another",
        advice:
          "Look again: each look clears what one that ended left behind. If this is found again, `boros doctor` shows what could not be cleared: end those processes and remove that folder by hand.",
      },
    ]);
  });
});
