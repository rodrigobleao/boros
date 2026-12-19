import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { linkIncidentsFolder, parseConfig } from "./config";
import { allowIncidentsWrites, repairProfile } from "./sandbox";
import { tempDir } from "./test-support";

const SANDBOX = { writable: ["/w/worktree", "/w/tmp"], deniedReads: ["/u/.ssh"] };

describe("the repair profile and the incidents folder", () => {
  afterEach(() => allowIncidentsWrites(null));

  it("allows writes to the configured incidents folder", () => {
    allowIncidentsWrites("/data/incidents");
    const rules = repairProfile(SANDBOX).split("\n");
    const allowed = rules.find((l) => l.startsWith("(allow file-write*")) ?? "";
    expect(allowed).toContain('(subpath "/data/incidents")');
  });

  it("runs nothing from the incidents folder", () => {
    allowIncidentsWrites("/data/incidents");
    const rules = repairProfile(SANDBOX).split("\n");
    expect(rules.find((l) => l.startsWith("(deny process-exec (subpath"))).toContain(
      '(subpath "/data/incidents")',
    );
    expect(rules.find((l) => l.startsWith("(deny file-map-executable"))).toContain(
      '(subpath "/data/incidents")',
    );
  });

  it("allows no other new folder", () => {
    allowIncidentsWrites("/data/incidents");
    const allowed = repairProfile(SANDBOX)
      .split("\n")
      .find((l) => l.startsWith("(allow file-write*"));
    const subpaths = [...(allowed ?? "").matchAll(/\(subpath "([^"]+)"\)/g)].map((m) => m[1]);
    expect(subpaths).toEqual(["/dev/fd", "/w/worktree", "/w/tmp", "/data/incidents"]);
  });

  it("opens no incidents folder to the sandbox when none is configured", () => {
    const stateDir = join(tempDir("sandbox"), "watchdog");
    const config = parseConfig({
      healthUrl: "http://127.0.0.1:7414/api/health",
      tokenFile: "/x/cli-token",
      heartService: "gui/501/dev.boros.heart",
      vapidFile: "/x/vapid.json",
      subscriptionsFile: "/x/subscriptions.json",
      waitStatusFile: "/x/wait.json",
      stateDir,
      logFile: "/x/watchdog.log",
    });
    allowIncidentsWrites(linkIncidentsFolder(config));
    const allowed = repairProfile(SANDBOX)
      .split("\n")
      .find((l) => l.startsWith("(allow file-write*"));
    const subpaths = [...(allowed ?? "").matchAll(/\(subpath "([^"]+)"\)/g)].map((m) => m[1]);
    expect(subpaths).toEqual(["/dev/fd", "/w/worktree", "/w/tmp"]);
  });

  it("refuses an incidents folder with a control character", () => {
    expect(() => allowIncidentsWrites("/data/in\ncidents")).toThrow(/control character/);
  });
});
