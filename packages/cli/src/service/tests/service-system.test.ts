import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, USAGE } from "../../constants.ts";
import { serviceBench } from "../../testing/service-bench.ts";

const BOROS = join(import.meta.dirname, "..", "..", "..", "bin", "boros.mjs");
const bench = serviceBench();

describe("a system that is not macOS", () => {
  for (const action of ["install", "remove", "status"]) {
    it(`says so on ${action}, and changes nothing`, () => {
      expect(bench.run(action, {}, {}, "linux")).toBe(EXIT_FAILED);
      expect(bench.complained).toEqual(["boros does not know how to run a service on linux"]);
      expect(bench.said).toEqual([]);
      expect(bench.calls()).toEqual([]);
      expect(readdirSync(bench.home)).toEqual([]);
      expect(existsSync(join(bench.folder, "data"))).toBe(false);
    });
  }

  it("answers the usage error to an unknown action, on any system", () => {
    expect(bench.run("restart")).toBe(EXIT_USAGE);
    expect(bench.run(undefined, {}, {}, "linux")).toBe(EXIT_USAGE);
    expect(bench.complained).toEqual([USAGE.trimEnd(), USAGE.trimEnd()]);
    expect(bench.calls()).toEqual([]);
  });
});

describe("boros service status, from the command line", () => {
  it("reads the home folder it is given", () => {
    const done = spawnSync(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", BOROS, "service", "status"],
      { cwd: bench.folder, encoding: "utf8", env: { ...process.env, HOME: bench.home } },
    );
    if (process.platform === "darwin") {
      expect(done.status).toBe(EXIT_OK);
      expect(done.stdout).toBe("the service is not installed\n");
    } else {
      expect(done.status).toBe(EXIT_FAILED);
      expect(done.stderr).toBe(`boros does not know how to run a service on ${process.platform}\n`);
    }
  });
});
