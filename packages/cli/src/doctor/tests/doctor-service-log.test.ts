import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { SERVICE_LABEL } from "../../service/service.ts";
import { propertyList } from "../../service/service-plist.ts";
import { serviceBench } from "../../testing/service-bench.ts";
import { SERVICE_LOG_LIMIT_BYTES, ServiceLogCheckup } from "../doctor-service-log.ts";

const bench = serviceBench();

function installedWithLog(logFile = join(bench.folder, "elsewhere", "service.log")): string {
  mkdirSync(dirname(bench.agent()), { recursive: true });
  writeFileSync(
    bench.agent(),
    propertyList({
      label: SERVICE_LABEL,
      arguments: ["/opt/node/bin/node", "boros.mjs", "serve"],
      path: "/usr/bin:/bin",
      workingDirectory: join(bench.folder, "elsewhere"),
      logFile,
    }),
  );
  return logFile;
}

function sized(bytes: number | undefined, platform = "darwin") {
  const asked: string[] = [];
  const part = new ServiceLogCheckup(bench.machine({}, platform), (file) => {
    asked.push(file);
    return bytes;
  });
  return { asked, part };
}

const NO_SERVICE = {
  name: "service log",
  status: "absent",
  seen: "No service of boros is installed here, so no service log is written.",
};

const MAKE_ROOM =
  "Move the file aside or remove it, then start the service again, for instance with `boros service install` with the same options: launchd opens the file when it starts the service, so a file removed under a running service is only let go when the service starts again.";

describe("a look at the log of the service", () => {
  it("names itself", () => {
    expect(new ServiceLogCheckup(bench.machine()).about).toBe("service log");
  });

  it("is absent where no service is installed, and on a system that is not macOS, and reads no size", async () => {
    const none = sized(1);
    expect(await none.part.examine()).toEqual([NO_SERVICE]);
    installedWithLog();
    const linux = sized(1, "linux");
    expect(await linux.part.examine()).toEqual([NO_SERVICE]);
    expect([...none.asked, ...linux.asked]).toEqual([]);
  });

  it("is absent when the file of the service names no log, and when the log is not there yet", async () => {
    mkdirSync(dirname(bench.agent()), { recursive: true });
    writeFileSync(bench.agent(), "<plist/>");
    expect(await new ServiceLogCheckup(bench.machine()).examine()).toEqual([
      {
        name: "service log",
        status: "absent",
        seen: "The installed service names no log file in its property list.",
      },
    ]);
    const log = installedWithLog();
    expect(await new ServiceLogCheckup(bench.machine()).examine()).toEqual([
      {
        name: "service log",
        where: log,
        status: "absent",
        seen: "The log that the installed service names is not there yet.",
      },
    ]);
  });

  it("is ok under the limit, and says the size of the log that the service names, read from the disk", async () => {
    const log = installedWithLog();
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, "x".repeat(2_500_000));
    expect(await new ServiceLogCheckup(bench.machine()).examine()).toEqual([
      {
        name: "service log",
        where: log,
        status: "ok",
        seen: "The service log holds 2 MB, under the limit of 100 MB.",
      },
    ]);
  });

  it("warns at a hundred megabytes, and not a byte before", async () => {
    const log = installedWithLog();
    const under = sized(SERVICE_LOG_LIMIT_BYTES - 1);
    expect(await under.part.examine()).toMatchObject([{ status: "ok" }]);
    const at = sized(SERVICE_LOG_LIMIT_BYTES);
    expect(await at.part.examine()).toEqual([
      {
        name: "service log",
        where: log,
        status: "warn",
        seen: "The service log holds 100 MB, at or past the limit of 100 MB, and boros never cuts this file.",
        advice: MAKE_ROOM,
      },
    ]);
    expect(at.asked).toEqual([log]);
    expect(SERVICE_LOG_LIMIT_BYTES).toBe(100_000_000);
  });

  it("warns past the limit with the size of the log", async () => {
    installedWithLog();
    const { part } = sized(2_345_678_901);
    expect(await part.examine()).toMatchObject([
      {
        status: "warn",
        seen: "The service log holds 2345 MB, at or past the limit of 100 MB, and boros never cuts this file.",
      },
    ]);
  });

  it("changes nothing: the log and the file of the service stay as they were, and launchd is asked nothing", async () => {
    const log = installedWithLog();
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, "the service started\n");
    const before = { log: statSync(log).mtimeMs, agent: readFileSync(bench.agent(), "utf8") };
    const part = new ServiceLogCheckup(bench.machine());
    await part.examine();
    await part.examine();
    expect(readFileSync(log, "utf8")).toBe("the service started\n");
    expect(statSync(log).mtimeMs).toBe(before.log);
    expect(readFileSync(bench.agent(), "utf8")).toBe(before.agent);
    expect(bench.calls()).toEqual([]);
  });
});
