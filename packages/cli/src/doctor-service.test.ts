import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { ServiceCheckup } from "./doctor-service.ts";
import { SERVICE_LABEL } from "./service.ts";
import { serviceBench, UID } from "./testing/service-bench.ts";

const bench = serviceBench();

/** Puts the file of the service where launchd looks for it, as an install would have. */
function installed(): void {
  mkdirSync(dirname(bench.agent()), { recursive: true });
  writeFileSync(bench.agent(), "<plist/>");
}

describe("a look at the service of the system", () => {
  it("names itself, and is absent on a system that is not macOS, where nothing is asked", async () => {
    const part = new ServiceCheckup(bench.machine({}, "linux"));
    expect(part.about).toBe("service");
    expect(await part.examine()).toEqual([
      {
        name: "service",
        status: "absent",
        seen: "The service of boros is for macOS, and this system is linux: here boros works when it is started by hand, or by a service of your own making.",
      },
    ]);
    expect(bench.calls()).toEqual([]);
  });

  it("is absent when the service is not installed, which is no fault, and launchd is not asked", async () => {
    expect(await new ServiceCheckup(bench.machine()).examine()).toEqual([
      {
        name: "service",
        status: "absent",
        seen: "The service is not installed: boros works when it is started by hand.",
      },
    ]);
    expect(bench.calls()).toEqual([]);
  });

  it("is ok when the service runs, and says as which process when launchd says it", async () => {
    installed();
    const running = bench.machine({ print: { code: 0, out: "state = running\n\tpid = 4711\n" } });
    expect(await new ServiceCheckup(running).examine()).toEqual([
      { name: "service", status: "ok", seen: "The service is installed and running, as process 4711." },
    ]);
    expect(bench.calls()).toEqual([`print gui/${UID}/${SERVICE_LABEL}`]);

    const silent = bench.machine({ print: { code: 0, out: "state = running" } });
    expect(await new ServiceCheckup(silent).examine()).toEqual([
      { name: "service", status: "ok", seen: "The service is installed and running." },
    ]);
  });

  it("is wrong when the service is installed and not running, and says where to read why", async () => {
    installed();
    const wrong = [
      {
        name: "service",
        status: "wrong",
        seen: "The service is installed and is not running.",
        advice:
          "Read service.log in the data folder that the service was installed with, which says why it ended. Then run `boros service install` again with the same options.",
      },
    ];
    const waiting = bench.machine({ print: { code: 0, out: "state = waiting\npid = 1" } });
    expect(await new ServiceCheckup(waiting).examine()).toEqual(wrong);
    expect(await new ServiceCheckup(bench.machine()).examine()).toEqual(wrong);
  });

  it("changes nothing: the file of the service and what launchd was asked are all it touched", async () => {
    installed();
    await new ServiceCheckup(bench.machine({ print: { code: 0, out: "state = running" } })).examine();
    expect(bench.calls().every((call) => call.startsWith("print "))).toBe(true);
    expect(bench.said).toEqual([]);
    expect(bench.complained).toEqual([]);
  });
});
