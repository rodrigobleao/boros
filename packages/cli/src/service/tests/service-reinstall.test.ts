import { describe, expect, it } from "vitest";
import { EXIT_FAILED, EXIT_OK } from "../../constants.ts";
import { serviceBench, UID } from "../../testing/service-bench.ts";
import { LOAD_TRIES, OLD_AGENT_WAIT_MS, SERVICE_LABEL, SERVICE_PAUSE_MS } from "../service.ts";

const bench = serviceBench();
const KNOWN = { code: 0, out: "state = not running" };
const FORGOTTEN = { code: 113, err: "Could not find service" };
const BUSY = { code: 5, err: "Bootstrap failed: 5: Input/output error" };

function count(verb: string): number {
  return bench.calls().filter((call) => call.startsWith(`${verb} `)).length;
}

describe("the limits of a reinstall", () => {
  it("wait a few seconds, in quarter seconds, and try the loading three times", () => {
    expect(OLD_AGENT_WAIT_MS).toBe(5_000);
    expect(SERVICE_PAUSE_MS).toBe(250);
    expect(LOAD_TRIES).toBe(3);
  });
});

describe("installing over an agent that launchd is still ending", () => {
  it("waits until launchd forgets the old agent, and then loads the new one once", () => {
    expect(bench.run("install", {}, { print: [KNOWN, KNOWN, FORGOTTEN] })).toBe(EXIT_OK);
    expect(bench.calls()).toEqual([
      `bootout gui/${UID}/${SERVICE_LABEL}`,
      `print gui/${UID}/${SERVICE_LABEL}`,
      `print gui/${UID}/${SERVICE_LABEL}`,
      `print gui/${UID}/${SERVICE_LABEL}`,
      `bootstrap gui/${UID} ${bench.agent()}`,
    ]);
    expect(bench.paused).toEqual([SERVICE_PAUSE_MS, SERVICE_PAUSE_MS]);
    expect(bench.said).toEqual([`the service is installed: ${bench.agent()}`]);
  });

  it("stops asking after the limit, and still tries to load", () => {
    expect(bench.run("install", {}, { print: KNOWN })).toBe(EXIT_OK);
    const pauses = OLD_AGENT_WAIT_MS / SERVICE_PAUSE_MS;
    expect(count("print")).toBe(pauses + 1);
    expect(bench.paused).toEqual(Array.from({ length: pauses }, () => SERVICE_PAUSE_MS));
    expect(bench.paused.reduce((sum, ms) => sum + ms, 0)).toBe(OLD_AGENT_WAIT_MS);
    expect(count("bootstrap")).toBe(1);
    expect(bench.calls().at(-1)).toBe(`bootstrap gui/${UID} ${bench.agent()}`);
  });

  it("tries the loading again when launchd refuses it once", () => {
    expect(bench.run("install", {}, { bootstrap: [BUSY, { code: 0 }] })).toBe(EXIT_OK);
    expect(bench.calls()).toEqual([
      `bootout gui/${UID}/${SERVICE_LABEL}`,
      `print gui/${UID}/${SERVICE_LABEL}`,
      `bootstrap gui/${UID} ${bench.agent()}`,
      `bootstrap gui/${UID} ${bench.agent()}`,
    ]);
    expect(bench.paused).toEqual([SERVICE_PAUSE_MS]);
    expect(bench.said).toEqual([`the service is installed: ${bench.agent()}`]);
    expect(bench.complained).toEqual([]);
  });

  it("gives up after the last try, with the error of that try, and does not pause after it", () => {
    const answers = [BUSY, { code: 5, err: "again" }, { code: 37, err: "the last error" }];
    expect(bench.run("install", {}, { bootstrap: answers })).toBe(EXIT_FAILED);
    expect(count("bootstrap")).toBe(LOAD_TRIES);
    expect(bench.paused).toEqual(Array.from({ length: LOAD_TRIES - 1 }, () => SERVICE_PAUSE_MS));
    expect(bench.complained).toEqual(["boros: could not load the service: the last error"]);
    expect(bench.said).toEqual([]);
  });

  for (const code of [3, 113]) {
    it(`does not wait when nothing was loaded (bootout ${code})`, () => {
      expect(bench.run("install", {}, { bootout: { code }, print: KNOWN })).toBe(EXIT_OK);
      expect(count("print")).toBe(0);
      expect(bench.paused).toEqual([]);
      expect(count("bootstrap")).toBe(1);
    });
  }
});

describe("the bench", () => {
  it("repeats the last answer once the list runs out", () => {
    expect(bench.run("install", {}, { bootstrap: [BUSY, { code: 7 }] })).toBe(EXIT_FAILED);
    expect(count("bootstrap")).toBe(LOAD_TRIES);
    expect(bench.complained).toEqual(["boros: could not load the service: launchctl ended with 7"]);
  });

  it("counts the calls of each run from the first", () => {
    bench.run("install", {}, { bootstrap: [BUSY, BUSY, BUSY, { code: 0 }] });
    bench.complained = [];
    expect(bench.run("install", {}, { bootstrap: [BUSY, { code: 0 }] })).toBe(EXIT_OK);
    expect(bench.complained).toEqual([]);
  });
});
