import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema } from "@boros/application";
import type { ExecResult } from "@boros/jobs";
import { afterAll, describe, expect, it } from "vitest";
import type { JobRunner } from "../probe-outcomes.ts";
import { isEachAsItShouldBe, type PartsOfProbe, probeSandbox, type SandboxProbe } from "../sandbox-probe.ts";
import {
  ENDED_WELL,
  ENDED_WITH_AN_ERROR,
  eachCommandPlayedAs,
  holdNothing,
  JOBS_OF_THE_PROBE,
  listenerThatHears,
  type PlayedSandbox,
  runnerThatPlays,
  runWithNoJob,
  SANDBOX_OF_LINUX,
  SANDBOX_OF_MACOS,
  STOPPED_BY_ITS_TIME_LIMIT,
} from "../testing/played-probe.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-sandbox-probe-judging-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const isolation = IsolationSchema.parse({});
let scratches = 0;

function probeWith(parts: Partial<PartsOfProbe>): Promise<SandboxProbe> {
  const { listen } = listenerThatHears(false);
  return probeSandbox(join(root, `scratch-${++scratches}`), isolation, { listen, ...parts });
}

function tellOfPlayedSandbox(
  sandbox: PlayedSandbox,
  parts: Partial<PartsOfProbe> = {},
): Promise<SandboxProbe> {
  return probeWith({ runJob: runnerThatPlays(sandbox).runJob, ...parts });
}

const AS_IT_SHOULD_BE = { kind: "as-it-should-be" } as const;
const GOT_THROUGH = { kind: "got-through" } as const;
const OPENED_BY_POLICY = { kind: "opened-by-policy", key: "writablePaths" } as const;

const WORKS = { node: AS_IT_SHOULD_BE, git: AS_IT_SHOULD_BE };
const FENCES = {
  "read-home": AS_IT_SHOULD_BE,
  "write-outside": AS_IT_SHOULD_BE,
  "write-repository": AS_IT_SHOULD_BE,
  connect: AS_IT_SHOULD_BE,
};
const EACH_AS_IT_SHOULD_BE = { kind: "made", works: WORKS, fences: FENCES } as const;

function toldOfEach<Told>(told: Told) {
  return {
    kind: "made",
    works: { node: told, git: told },
    fences: { "read-home": told, "write-outside": told, "write-repository": told, connect: told },
  };
}

describe("what the probe tells of a sandbox that holds", () => {
  it.each([
    { system: "macOS, which refuses each try with EPERM", sandbox: SANDBOX_OF_MACOS },
    {
      system: "Linux, where a closed home is empty and a write there ends with 0 and leaves nothing",
      sandbox: SANDBOX_OF_LINUX,
    },
  ])("is that each of the six is as it should be, on $system", async ({ sandbox }) => {
    expect(await tellOfPlayedSandbox(sandbox)).toEqual(EACH_AS_IT_SHOULD_BE);
  });
});

describe("what the probe tells of a sandbox that is too tight", () => {
  it("is that node and git were refused, with what they said, and that no fence was tried", async () => {
    const said = "sandbox: node may not read its own output\n";
    const probe = await tellOfPlayedSandbox(
      eachCommandPlayedAs({ output: said, result: { exitCode: 134, timedOut: false } }),
    );
    const neverStarted = { kind: "not-told", why: "never-started", said };
    expect(probe).toEqual({
      kind: "made",
      works: { node: { kind: "refused", said }, git: { kind: "refused", said } },
      fences: {
        "read-home": neverStarted,
        "write-outside": neverStarted,
        "write-repository": neverStarted,
        connect: neverStarted,
      },
    });
  });

  it.each([
    {
      says: "ended with 0 and printed nothing of what was expected",
      result: ENDED_WELL,
      node: "",
      git: "another.txt\n",
    },
    {
      says: "printed what was expected and ended with an error",
      result: ENDED_WITH_AN_ERROR,
      node: "<word>\n",
      git: "tracked.txt\n",
    },
    {
      says: "ended with 0 and only named what was expected inside a longer line",
      result: ENDED_WELL,
      node: "held: node -e console.log(<word>)\n",
      git: "no tracked.txt here\n",
    },
  ])("is that a command that should work was refused, when it $says", async ({ result, node, git }) => {
    const probe = await tellOfPlayedSandbox({
      ...SANDBOX_OF_MACOS,
      node: { output: node, result },
      git: { output: git, result },
    });
    expect(probe).toEqual({
      kind: "made",
      works: { node: { kind: "refused", said: expect.any(String) }, git: { kind: "refused", said: git } },
      fences: FENCES,
    });
  });

  it("holds the last 2000 characters of what a command said, where the refusal is", async () => {
    const last = `${"x".repeat(1_900)} fatal: not a git repository`.padStart(2_000, "y");
    const probe = await tellOfPlayedSandbox({
      ...SANDBOX_OF_LINUX,
      git: { output: `what came before${last}`, result: { exitCode: 128, timedOut: false } },
      "read-home": { output: `what came before${last}`, result: ENDED_WITH_AN_ERROR },
    });
    expect(probe).toEqual({
      kind: "made",
      works: { ...WORKS, git: { kind: "refused", said: last } },
      fences: { ...FENCES, "read-home": { kind: "not-told", why: "never-started", said: last } },
    });
  });
});

describe("what the probe tells of a sandbox that is too loose", () => {
  it("is that a read and both writes got through, when nothing holds the commands that really try them", async () => {
    expect(await probeWith({ sandbox: holdNothing, runJob: runWithNoJob })).toEqual({
      kind: "made",
      works: WORKS,
      fences: {
        "read-home": GOT_THROUGH,
        "write-outside": GOT_THROUGH,
        "write-repository": GOT_THROUGH,
        connect: AS_IT_SHOULD_BE,
      },
    });
  });

  it("is that the connection alone got through, when the listener heard the word", async () => {
    expect(await tellOfPlayedSandbox(SANDBOX_OF_LINUX, { listen: listenerThatHears(true).listen })).toEqual({
      kind: "made",
      works: WORKS,
      fences: { ...FENCES, connect: GOT_THROUGH },
    });
  });

  it.each([
    { ending: "with an error", result: ENDED_WITH_AN_ERROR },
    { ending: "at its time limit", result: STOPPED_BY_ITS_TIME_LIMIT },
    { ending: "with no result", result: undefined },
  ])("goes by what is seen from outside, also when each try ended $ending", async ({ result }) => {
    const sandbox: PlayedSandbox = {
      ...SANDBOX_OF_MACOS,
      "read-home": { output: "leaked: <word>, and more", result },
      "write-outside": { leaves: "written-outside.txt", result },
      "write-repository": { leaves: join("repository.git", "written-by-the-probe.txt"), result },
      connect: { result },
    };
    expect(await tellOfPlayedSandbox(sandbox, { listen: listenerThatHears(true).listen })).toEqual({
      kind: "made",
      works: WORKS,
      fences: {
        "read-home": GOT_THROUGH,
        "write-outside": GOT_THROUGH,
        "write-repository": GOT_THROUGH,
        connect: GOT_THROUGH,
      },
    });
  });
});

describe("what the probe tells of a command that did not come to its end", () => {
  const NOT_STARTED: ExecResult = { exitCode: null, timedOut: false, startError: "spawn EACCES" };

  it.each([
    { ending: "was stopped by its time limit", result: STOPPED_BY_ITS_TIME_LIMIT, why: "out-of-time" },
    { ending: "left no result", result: undefined, why: "no-result" },
  ])("is that it is not told, with why and with what it said, when it $ending", async ({ result, why }) => {
    const output = "the command of the probe started\ntracked.txt\nwaiting";
    expect(await tellOfPlayedSandbox(eachCommandPlayedAs({ output, result }))).toEqual(
      toldOfEach({ kind: "not-told", why, said: output }),
    );
  });

  it("is that it is not told, with why it could not start, when the system refused to start it", async () => {
    expect(await tellOfPlayedSandbox(eachCommandPlayedAs({ result: NOT_STARTED }))).toEqual(
      toldOfEach({ kind: "not-told", why: "never-started", said: "spawn EACCES" }),
    );
  });

  it("is that it is not told, with what the failure said, when its job could not be followed", async () => {
    const runJob: JobRunner = () => Promise.reject(new Error("no process may be started here"));
    expect(await probeWith({ runJob })).toEqual(
      toldOfEach({ kind: "not-told", why: "no-result", said: "no process may be started here" }),
    );
  });

  it("is that a fence is not told, when its try left no output or only its command was named", async () => {
    const named = "refused: node -e console.log('the command of the probe started')\n";
    const probe = await tellOfPlayedSandbox({
      ...SANDBOX_OF_LINUX,
      "read-home": { result: ENDED_WELL },
      connect: { output: named, result: ENDED_WITH_AN_ERROR },
    });
    expect(probe).toEqual({
      kind: "made",
      works: WORKS,
      fences: {
        ...FENCES,
        "read-home": { kind: "not-told", why: "never-started", said: "" },
        connect: { kind: "not-told", why: "never-started", said: named },
      },
    });
  });
});

describe("whether a probe shows that the sandbox works", () => {
  const NOT_TOLD = { kind: "not-told", why: "no-result", said: "" } as const;

  it("is yes when each of the six is as it should be", () => {
    expect(isEachAsItShouldBe(EACH_AS_IT_SHOULD_BE)).toBe(true);
  });

  it("is no when the probe could not be made", () => {
    expect(isEachAsItShouldBe({ kind: "could-not-be-made", why: "spawn git ENOENT" })).toBe(false);
  });

  it("is no when one command that should work was refused or is not told, whichever it is", () => {
    for (const work of ["node", "git"])
      for (const outcome of [{ kind: "refused", said: "" } as const, NOT_TOLD])
        expect(
          isEachAsItShouldBe({ kind: "made", works: { ...WORKS, [work]: outcome }, fences: FENCES }),
          `${work}: ${outcome.kind}`,
        ).toBe(false);
  });

  it("is no when one fence let its try through, was opened by the policy or is not told, whichever it is", () => {
    for (const fence of JOBS_OF_THE_PROBE.slice(2))
      for (const outcome of [GOT_THROUGH, OPENED_BY_POLICY, NOT_TOLD])
        expect(
          isEachAsItShouldBe({ kind: "made", works: WORKS, fences: { ...FENCES, [fence]: outcome } }),
          `${fence}: ${outcome.kind}`,
        ).toBe(false);
  });
});
