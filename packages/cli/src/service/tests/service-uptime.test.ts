import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT_OK } from "../../constants.ts";
import { serviceBench } from "../../testing/service-bench.ts";
import { PS, SERVICE_LOG_FILE } from "../service.ts";

const bench = serviceBench();
const RUNNING = { code: 0, out: "gui/501/dev.boros.serve = {\n\tstate = running\n\tpid = 4242\n}" };

/** What status says once the service is installed, with launchctl answering as given. */
function status(print = RUNNING): string[] {
  bench.run("install");
  bench.said = [];
  expect(bench.run("status", {}, { print })).toBe(EXIT_OK);
  return bench.said;
}

const LOG = () => `log: ${join(bench.folder, "data", SERVICE_LOG_FILE)}`;

describe("the program that says how long a process has run", () => {
  it("is ps", () => {
    expect(PS).toBe("/bin/ps");
  });
});

describe("service status, while the service runs", () => {
  const cases: readonly [string, string][] = [
    ["05:07", "running for 5 minutes"],
    ["03:12:09", "running for 3 hours 12 minutes"],
    ["2-01:00:00", "running for 2 days 1 hour"],
    ["1-00:01:00", "running for 1 day 1 minute"],
    ["01:00:00", "running for 1 hour"],
    ["01:00", "running for 1 minute"],
    ["00:59", "running for 59 seconds"],
    ["00:40", "running for 40 seconds"],
    ["00:01", "running for 1 second"],
  ];
  for (const [elapsed, line] of cases) {
    it(`says "${line}" when ps answers ${elapsed}, between the pid and the log`, () => {
      bench.ps = { code: 0, out: `   ${elapsed}\n` };
      expect(status()).toEqual(["the service is installed and running", "pid: 4242", line, LOG()]);
    });
  }

  it("asks ps about the pid that launchctl gave", () => {
    status();
    expect(bench.psCalls()).toEqual(["-o etime= -p 4242"]);
  });

  it("says no time, and the rest as before, when ps fails", () => {
    bench.ps = { code: 1, out: "05:07", err: "no such process" };
    expect(status()).toEqual(["the service is installed and running", "pid: 4242", LOG()]);
    expect(bench.psCalls()).toHaveLength(1);
  });

  for (const answer of ["", "soon", "5 minutes", "1-05:07", "12:05:07:01", "-01:00"]) {
    it(`says no time, and the rest as before, when ps answers "${answer}"`, () => {
      bench.ps = { code: 0, out: answer };
      expect(status()).toEqual(["the service is installed and running", "pid: 4242", LOG()]);
    });
  }
});

describe("service status, when nothing runs", () => {
  it("does not ask ps when the service is not installed", () => {
    expect(bench.run("status")).toBe(EXIT_OK);
    expect(bench.said).toEqual(["the service is not installed"]);
    expect(bench.psCalls()).toEqual([]);
  });

  it("does not ask ps when the service is not running", () => {
    expect(status({ code: 0, out: "state = waiting\npid = 1" })).toEqual([
      "the service is installed and not running",
    ]);
    expect(status({ code: 113, out: "state = running\npid = 1" })).toEqual([
      "the service is installed and not running",
    ]);
    expect(bench.psCalls()).toEqual([]);
  });

  it("does not ask ps when launchctl shows no pid", () => {
    expect(status({ code: 0, out: "state = running" })).toEqual([
      "the service is installed and running",
      LOG(),
    ]);
    expect(bench.psCalls()).toEqual([]);
  });
});
