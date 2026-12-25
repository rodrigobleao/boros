import { homedir } from "node:os";
import { performance } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";
import { CLOCK } from "./clock.ts";
import { LAUNCHCTL, PS, SERVICE_LABEL, SERVICE_LOG_FILE, thisMachine } from "./service.ts";
import { listenAddressOf, logFileOf, propertyList, variablesOf } from "./service-plist.ts";

const SPEC = {
  label: "x.y",
  arguments: ["/node", "serve"],
  path: "/bin",
  workingDirectory: "/w",
  logFile: "/w/log",
};

describe("the property list", () => {
  it("is the whole document", () => {
    expect(propertyList(SPEC)).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>x.y</string>
  <key>ProgramArguments</key>
  <array>
    <string>/node</string>
    <string>serve</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/bin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>WorkingDirectory</key>
  <string>/w</string>
  <key>StandardOutPath</key>
  <string>/w/log</string>
  <key>StandardErrorPath</key>
  <string>/w/log</string>
</dict>
</plist>
`);
  });

  it("escapes each of the five characters, and the log file comes back as it was", () => {
    const logFile = `/a&b<c>d"e'f&amp;g&lt;`;
    const list = propertyList({ ...SPEC, logFile });
    expect(list).toContain("/a&amp;b&lt;c&gt;d&quot;e&apos;f&amp;amp;g&amp;lt;");
    expect(logFileOf(list)).toBe(logFile);
  });

  it("has no log file to read back when it is not a property list of boros", () => {
    expect(logFileOf("<plist></plist>")).toBeUndefined();
  });
});

describe("the variables that a property list carries", () => {
  it("are the names under its environment, and never a value", () => {
    expect(variablesOf(propertyList(SPEC))).toEqual(["PATH"]);
    const two =
      "<dict><key>EnvironmentVariables</key>\n<dict><key>PATH</key><string>/bin</string><key>A_KEY</key><string>v</string></dict><key>Label</key></dict>";
    expect(variablesOf(two)).toEqual(["PATH", "A_KEY"]);
  });

  it("are none when the list has no environment, or is not of boros", () => {
    expect(variablesOf(propertyList({ ...SPEC, path: undefined }))).toEqual([]);
    expect(variablesOf("<plist/>")).toEqual([]);
  });

  it("come back as they were written when a name was escaped", () => {
    const list = "<key>EnvironmentVariables</key> <dict> <key>A&amp;B&lt;C</key> <string>x</string> </dict>";
    expect(variablesOf(list)).toEqual(["A&B<C"]);
  });
});

describe("the address that a property list tells boros to listen on", () => {
  const told = (...listen: string[]) =>
    listenAddressOf(propertyList({ ...SPEC, arguments: ["/node", "serve", ...listen, "--data", "/w"] }));

  it("is what follows --listen, in the next argument or after an equals sign, as it was written", () => {
    expect(told("--listen", "127.0.0.1:8787")).toBe("127.0.0.1:8787");
    expect(told("--listen=0.0.0.0:8787")).toBe("0.0.0.0:8787");
    expect(told("--listen", "a&b<c:1")).toBe("a&b<c:1");
    expect(told("--listen", "")).toBe("");
  });

  it("is none when the arguments name none", () => {
    expect(told()).toBeUndefined();
    expect(told("--listener", "127.0.0.1:8787")).toBeUndefined();
    expect(listenAddressOf("<plist/>")).toBeUndefined();
  });
});

describe("the names of the service", () => {
  it("are fixed", () => {
    expect(SERVICE_LABEL).toBe("dev.boros.serve");
    expect(SERVICE_LOG_FILE).toBe("service.log");
  });
});

describe("this machine", () => {
  it("is what the process says", () => {
    const machine = thisMachine();
    expect(machine).toMatchObject({
      platform: process.platform,
      home: homedir(),
      uid: process.getuid?.(),
      program: LAUNCHCTL,
      ps: PS,
      execPath: process.execPath,
      path: process.env["PATH"],
      clock: CLOCK,
    });
  });

  it("blocks for the pause it is asked for", () => {
    const pause = 30;
    const start = performance.now();
    thisMachine().pause(pause);
    expect(performance.now() - start).toBeGreaterThanOrEqual(pause);
  });

  it("says on the output and complains on the error output", () => {
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      thisMachine().say("one");
      thisMachine().complain("two");
      expect(out).toHaveBeenCalledWith("one\n");
      expect(err).toHaveBeenCalledWith("two\n");
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
  });
});
