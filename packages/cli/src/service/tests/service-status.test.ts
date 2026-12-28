import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT_OK } from "../../constants.ts";
import { serviceBench, UID } from "../../testing/service-bench.ts";
import { SERVICE_LABEL, SERVICE_LOG_FILE } from "../service.ts";

const bench = serviceBench();
const run = bench.run;
const AGENT = () => bench.agent();

describe("service status", () => {
  it("says not installed, and only reads", () => {
    expect(run("status")).toBe(EXIT_OK);
    expect(bench.said).toEqual(["the service is not installed"]);
    expect(bench.calls()).toEqual([]);
    expect(readdirSync(bench.home)).toEqual([]);
  });

  it("says installed and running, with the pid, for how long and the log", () => {
    run("install");
    bench.said = [];
    const out = "gui/501/dev.boros.serve = {\n\tstate = running\n\tpid = 4242\n}";
    expect(run("status", {}, { print: { code: 0, out } })).toBe(EXIT_OK);
    expect(bench.calls().at(-1)).toBe(`print gui/${UID}/${SERVICE_LABEL}`);
    expect(bench.said).toEqual([
      "the service is installed and running",
      "pid: 4242",
      "running for 5 minutes",
      `log: ${join(bench.folder, "data", SERVICE_LOG_FILE)}`,
    ]);
  });

  it("says installed and running without a pid when launchctl shows none", () => {
    run("install");
    bench.said = [];
    run("status", {}, { print: { code: 0, out: "state = running" } });
    expect(bench.said).toEqual([
      "the service is installed and running",
      `log: ${join(bench.folder, "data", SERVICE_LOG_FILE)}`,
    ]);
  });

  it("says installed and not running when the state is another", () => {
    run("install");
    bench.said = [];
    run("status", {}, { print: { code: 0, out: "state = waiting\npid = 1" } });
    expect(bench.said).toEqual(["the service is installed and not running"]);
  });

  it("says installed and not running when launchctl does not know the service", () => {
    run("install");
    bench.said = [];
    run("status", {}, { print: { code: 113, out: "state = running" } });
    expect(bench.said).toEqual(["the service is installed and not running"]);
  });

  it("shows no log when the file of the agent does not say where it is", () => {
    run("install");
    writeFileSync(AGENT(), "<plist></plist>");
    bench.said = [];
    run("status", {}, { print: { code: 0, out: "state = running" } });
    expect(bench.said).toEqual(["the service is installed and running"]);
  });
});
