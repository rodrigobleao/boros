import { describe, expect, it } from "vitest";
import { type ProbeEnding, requireSandboxWhereExpected, waitForEndingOfProbe } from "./sandbox-expected.ts";

const NOT_HELD = { PATH: "/usr/bin" };
const HELD = { PATH: "/usr/bin", SANDBOX_RUNTIME: "1" };

const PASSED: ProbeEnding = { kind: "ran", result: { exitCode: 0, timedOut: false }, output: "" };
const ABORTED: ProbeEnding = {
  kind: "ran",
  result: { exitCode: 134, timedOut: false },
  output: "node: a standard descriptor was refused\n",
};
const LEFT_NO_RESULT: ProbeEnding = { kind: "ran", result: undefined, output: "" };
const COULD_NOT_RUN: ProbeEnding = { kind: "could-not-run", why: "spawn EPERM" };
const FAILED_PROBES = [ABORTED, LEFT_NO_RESULT, COULD_NOT_RUN];

const DID_NOT_PASS = "macOS always has what the sandbox needs, and the probe of this suite did not pass: it ";

describe("a suite that needs a real sandbox", () => {
  it.each([
    {
      ending: "ended with 134",
      probe: ABORTED,
      said: "ended with exit code 134. The end of its output:\nnode: a standard descriptor was refused\n",
    },
    {
      ending: "ended with no result at all",
      probe: LEFT_NO_RESULT,
      said: "ended with no result. The end of its output:\n(nothing)",
    },
    {
      ending: "ran out of time",
      probe: { kind: "ran", result: { exitCode: null, timedOut: true }, output: "waiting" },
      said: "ended with exit code null, stopped by its time limit. The end of its output:\nwaiting",
    },
    {
      ending: "did not start",
      probe: {
        kind: "ran",
        result: { exitCode: null, timedOut: false, startError: "spawn ENOENT" },
        output: "",
      },
      said: "ended with exit code null, not started: spawn ENOENT. The end of its output:\n(nothing)",
    },
    { ending: "could not be run", probe: COULD_NOT_RUN, said: "could not be run: spawn EPERM" },
  ] satisfies { ending: string; probe: ProbeEnding; said: string }[])(
    "fails on a macOS that is not held, and says how, when its probe $ending",
    ({ probe, said }) => {
      expect(() => requireSandboxWhereExpected("darwin", NOT_HELD, probe)).toThrow(
        new Error(`${DID_NOT_PASS}${said}`),
      );
    },
  );

  it("shows the end of a long output when it fails, and not its start", () => {
    const output = `the first words${"x".repeat(2000 - "the last words".length)}the last words`;
    const probe: ProbeEnding = { ...ABORTED, output };
    const shown = output.slice("the first words".length);
    expect(() => requireSandboxWhereExpected("darwin", NOT_HELD, probe)).toThrow(
      new Error(`${DID_NOT_PASS}ended with exit code 134. The end of its output:\n${shown}`),
    );
  });

  it("is skipped on a macOS that is itself held in a sandbox, when its probe fails", () => {
    for (const probe of FAILED_PROBES)
      expect(requireSandboxWhereExpected("darwin", HELD, probe), JSON.stringify(probe)).toBe(false);
  });

  it("is skipped on Linux, held or not, when its probe fails", () => {
    for (const probe of FAILED_PROBES) {
      expect(requireSandboxWhereExpected("linux", NOT_HELD, probe), JSON.stringify(probe)).toBe(false);
      expect(requireSandboxWhereExpected("linux", HELD, probe), JSON.stringify(probe)).toBe(false);
    }
  });

  it("runs on both systems, held or not, when its probe passes", () => {
    for (const platform of ["darwin", "linux"] as const) {
      expect(requireSandboxWhereExpected(platform, NOT_HELD, PASSED), platform).toBe(true);
      expect(requireSandboxWhereExpected(platform, HELD, PASSED), platform).toBe(true);
    }
  });
});

describe("how the probe of a suite ended", () => {
  it("is its result and its output, when it ran", async () => {
    const result = { exitCode: 134, timedOut: false };
    const probe = Promise.resolve({ dir: "/jobs/job-1", result, output: "refused" });
    expect(await waitForEndingOfProbe(probe)).toEqual({ kind: "ran", result, output: "refused" });
  });

  it("is why it could not be run, when starting it or following it fails", async () => {
    const probe = Promise.reject(new Error("spawn EPERM"));
    expect(await waitForEndingOfProbe(probe)).toEqual(COULD_NOT_RUN);
  });
});
