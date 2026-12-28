import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { checkUp } from "@boros/application";
import { describe, expect, it } from "vitest";
import { doctorLines } from "../../commands/doctor.ts";
import { DEFAULT_LISTEN } from "../../service/serve.ts";
import { SERVICE_LABEL } from "../../service/service.ts";
import { propertyList } from "../../service/service-plist.ts";
import { serviceBench } from "../../testing/service-bench.ts";
import { ListenCheckup } from "../doctor-listen.ts";

const bench = serviceBench();

function writeServiceFile(...listen: string[]): void {
  mkdirSync(dirname(bench.agent()), { recursive: true });
  writeFileSync(
    bench.agent(),
    propertyList({
      label: SERVICE_LABEL,
      arguments: ["/opt/node/bin/node", "boros.mjs", "serve", "--data", "/data", ...listen],
      path: "/usr/bin:/bin",
      workingDirectory: "/data",
      logFile: "/data/service.log",
    }),
  );
}

const lookAt = (commandLineAddress: string) =>
  checkUp([new ListenCheckup(commandLineAddress, bench.machine())], { projects: [] });

const REINSTALL =
  "Run `boros service install` again with the same options and an address on this machine, as in `--listen 127.0.0.1:8787`.";
const NAME_ANOTHER =
  "Name an address on this machine, as in `--listen 127.0.0.1:8787`, or leave `--listen` out.";

describe("a look at where boros listens, with no service installed", () => {
  it("is ok at the default address, and says that it is the default", async () => {
    expect(new ListenCheckup(DEFAULT_LISTEN, bench.machine()).about).toBe("listen address");
    expect(await lookAt(DEFAULT_LISTEN)).toEqual([
      {
        name: "listen address",
        status: "ok",
        seen: "boros listens on 127.0.0.1:8787, which is this machine only: the address that `boros serve` takes when its command line gives no other.",
      },
    ]);
  });

  it("tells the address that the command line gives, and that it comes from there", async () => {
    expect(await lookAt("localhost:9000")).toEqual([
      {
        name: "listen address",
        status: "ok",
        seen: "boros listens on localhost:9000, which is this machine only: the address that the command line gives with `--listen`.",
      },
    ]);
  });

  it("is wrong for an address of the command line that is not this machine, and names no file", async () => {
    expect(await lookAt("192.168.1.10:8787")).toEqual([
      {
        name: "listen address",
        status: "wrong",
        seen: "boros refuses to listen on the address that the command line gives with `--listen`. boros listens only on this machine, and 192.168.1.10 is not it: name localhost, an address in 127.0.0.0/8 or [::1], as in 127.0.0.1:8787.",
        said: "192.168.1.10:8787",
        advice: NAME_ANOTHER,
      },
    ]);
  });
});

describe("a look at where boros listens, with the service installed", () => {
  it("tells the address of the file of the service, whatever the command line gives", async () => {
    writeServiceFile("--listen", "[::1]:9000");
    const told = [
      {
        name: "listen address",
        status: "ok",
        seen: "boros listens on [::1]:9000, which is this machine only: the address that the installed service is started with.",
        where: bench.agent(),
      },
    ];
    expect(await lookAt("localhost:7000")).toEqual(told);
    expect(await lookAt("0.0.0.0:7000")).toEqual(told);
  });

  it("is wrong when the file names 0.0.0.0, with the file as where, and says to install the service again", async () => {
    writeServiceFile("--listen", "0.0.0.0:8787");
    const findings = await lookAt(DEFAULT_LISTEN);
    expect(findings).toEqual([
      {
        name: "listen address",
        status: "wrong",
        seen: "boros refuses to listen on the address that the installed service is started with. boros listens only on this machine, and 0.0.0.0 is not it: name localhost, an address in 127.0.0.0/8 or [::1], as in 127.0.0.1:8787.",
        said: "0.0.0.0:8787",
        advice: REINSTALL,
        where: bench.agent(),
      },
    ]);
    expect(doctorLines(findings).slice(1, 4)).toEqual([
      `       at: ${bench.agent()}`,
      "       said: 0.0.0.0:8787",
      `       do: ${REINSTALL}`,
    ]);
  });

  it("is wrong when the address of the file cannot be read as a host and a port", async () => {
    writeServiceFile("--listen", "nowhere");
    expect(await lookAt(DEFAULT_LISTEN)).toEqual([
      {
        name: "listen address",
        status: "wrong",
        seen: "boros refuses to listen on the address that the installed service is started with. The address to listen on is a host and a port, as in 127.0.0.1:8787.",
        said: "nowhere",
        advice: REINSTALL,
        where: bench.agent(),
      },
    ]);
  });

  it("tells the default for a file that names no address, since that is where its boros listens", async () => {
    writeServiceFile();
    expect(await lookAt("localhost:7000")).toEqual([
      {
        name: "listen address",
        status: "ok",
        seen: "boros listens on 127.0.0.1:8787, which is this machine only: the address that the installed service is started with.",
        where: bench.agent(),
      },
    ]);
  });

  it("changes nothing: the file stays as it was, and launchd is asked nothing", async () => {
    writeServiceFile("--listen", "0.0.0.0:8787");
    const before = readFileSync(bench.agent(), "utf8");
    await lookAt(DEFAULT_LISTEN);
    expect(readFileSync(bench.agent(), "utf8")).toBe(before);
    expect(bench.calls()).toEqual([]);
    expect(bench.said).toEqual([]);
    expect(bench.complained).toEqual([]);
  });
});
