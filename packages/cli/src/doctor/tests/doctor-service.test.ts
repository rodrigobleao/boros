import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { canWork, type Installed, ProjectConfigSchema } from "@boros/application";
import { TEST_PROJECT } from "@boros/application/testing";
import { describe, expect, it, vi } from "vitest";
import { SERVICE_LABEL } from "../../service/service.ts";
import { propertyList } from "../../service/service-plist.ts";
import { serviceBench, UID } from "../../testing/service-bench.ts";
import { ServiceCheckup } from "../doctor-service.ts";

const bench = serviceBench();

/** A project that signs its notices with the secret in the variable given, or sends them without one when none is. */
function noticing(id: string, secretVariable?: string): Installed["projects"][number] {
  const notices = { url: "https://example.com/notices", ...(secretVariable ? { secretVariable } : {}) };
  return ProjectConfigSchema.parse({
    id,
    organization: "acme",
    repository: `/repositories/${id}.git`,
    notices,
  });
}

/** A project that wants no notices. */
const QUIET = ProjectConfigSchema.parse({
  id: "blog",
  organization: "acme",
  repository: "/repositories/blog.git",
});

const NONE: Installed = { projects: [] };
const SIGNED: Installed = { projects: [noticing("shop", "SHOP_SECRET")] };

const RUNNING = { print: { code: 0, out: "state = running\n\tpid = 4711\n" } };

const flagsThatNameDataFolder = () => ["--data", join(bench.folder, "data")];

const warningOfServiceWithoutLauncher = () => ({
  name: "service",
  status: "warn",
  seen: "The installed service starts boros itself, and not through the launcher that `boros service install` puts in the data folder: when a version that boros takes does not work, nothing goes back by itself.",
  advice: "Run `boros service install` again with the same options.",
  where: bench.agent(),
});

/** Puts the file of the service where launchd looks for it, as an install would have, or the text given. */
function installed(
  list = propertyList({
    label: SERVICE_LABEL,
    arguments: [
      "/opt/node/bin/node",
      join(bench.folder, "data", "service-launcher.mts"),
      "/boros",
      ...flagsThatNameDataFolder(),
    ],
    path: "/usr/bin:/bin",
    workingDirectory: join(bench.folder, "data"),
    logFile: join(bench.folder, "data", "service.log"),
  }),
): void {
  mkdirSync(dirname(bench.agent()), { recursive: true });
  writeFileSync(bench.agent(), list);
}

const CANNOT_CARRY =
  "The service of boros is started only with what its file carries, and `boros service install` does not write the secrets of a project there, since any program of yours can read that file. Remove the service with `boros service remove` and start boros by hand with `boros serve` from a terminal where the variable is set, or take `notices.secretVariable` out of the project file to send its notices unsigned.";

describe("a look at the service of the system", () => {
  it("names itself, and is absent on a system that is not macOS, where nothing is asked", async () => {
    const part = new ServiceCheckup(bench.machine({}, "linux"));
    expect(part.about).toBe("service");
    expect(await part.examine(SIGNED)).toEqual([
      {
        name: "service",
        status: "absent",
        seen: "The service of boros is for macOS, and this system is linux: here boros works when it is started by hand, or by a service of your own making.",
      },
    ]);
    expect(bench.calls()).toEqual([]);
  });

  it("is absent when the service is not installed, which is no fault, and launchd is not asked", async () => {
    expect(await new ServiceCheckup(bench.machine()).examine(SIGNED)).toEqual([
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
    expect(await new ServiceCheckup(running).examine(NONE)).toEqual([
      { name: "service", status: "ok", seen: "The service is installed and running, as process 4711." },
    ]);
    expect(bench.calls()).toEqual([`print gui/${UID}/${SERVICE_LABEL}`]);

    const silent = bench.machine({ print: { code: 0, out: "state = running" } });
    expect(await new ServiceCheckup(silent).examine(NONE)).toEqual([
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
    expect(await new ServiceCheckup(waiting).examine(NONE)).toEqual(wrong);
    expect(await new ServiceCheckup(bench.machine()).examine(NONE)).toEqual(wrong);
    expect(await new ServiceCheckup(bench.machine()).examine({ projects: [TEST_PROJECT] })).toEqual(wrong);
  });

  it("changes nothing: the file of the service and what launchd was asked are all it touched", async () => {
    installed();
    await new ServiceCheckup(bench.machine({ print: { code: 0, out: "state = running" } })).examine(SIGNED);
    expect(bench.calls().every((call) => call.startsWith("print "))).toBe(true);
    expect(bench.said).toEqual([]);
    expect(bench.complained).toEqual([]);
  });
});

describe("a look at the variables that the service is started with", () => {
  it("is wrong when a project names a variable that the file does not carry, and never says its value", async () => {
    installed();
    vi.stubEnv("SHOP_SECRET", "the-signing-secret");
    try {
      expect(await new ServiceCheckup(bench.machine(RUNNING)).examine(SIGNED)).toEqual([
        {
          name: "service",
          status: "wrong",
          seen: "The service is installed and running, as process 4711. Its file does not carry variables that projects name, so the service is started without them: SHOP_SECRET (named by shop).",
          advice: CANNOT_CARRY,
          where: bench.agent(),
        },
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(JSON.stringify(await new ServiceCheckup(bench.machine(RUNNING)).examine(SIGNED))).not.toContain(
      "the-signing-secret",
    );
    expect(bench.calls().every((call) => call === `print gui/${UID}/${SERVICE_LABEL}`)).toBe(true);
  });

  it("is wrong when the service is also not running, and says both", async () => {
    installed();
    const [finding] = await new ServiceCheckup(bench.machine()).examine(SIGNED);
    expect(finding).toEqual({
      name: "service",
      status: "wrong",
      seen: "The service is installed and is not running. Its file does not carry variables that projects name, so the service is started without them: SHOP_SECRET (named by shop).",
      advice: `Read service.log in the data folder that the service was installed with, which says why it ended. ${CANNOT_CARRY}`,
      where: bench.agent(),
    });
  });

  it("has nothing to say of a variable that the file carries", async () => {
    installed(
      "<plist><dict><key>EnvironmentVariables</key><dict><key>PATH</key><string>/bin</string><key>SHOP_SECRET</key><string>x</string></dict></dict></plist>",
    );
    expect(await new ServiceCheckup(bench.machine(RUNNING)).examine(SIGNED)).toEqual([
      { name: "service", status: "ok", seen: "The service is installed and running, as process 4711." },
      warningOfServiceWithoutLauncher(),
    ]);
  });

  it("names a variable once, with every project that names it, in the order of the projects", async () => {
    installed("<plist/>");
    const projects = [
      noticing("shop", "SHARED"),
      noticing("blog", "BLOG_SECRET"),
      noticing("wiki", "SHARED"),
    ];
    const [finding] = await new ServiceCheckup(bench.machine(RUNNING)).examine({ projects });
    expect(finding?.seen).toBe(
      "The service is installed and running, as process 4711. Its file does not carry variables that projects name, so the service is started without them: SHARED (named by shop, wiki), BLOG_SECRET (named by blog).",
    );
  });

  it("is as before for a project with notices and no secret, and for one without notices", async () => {
    installed();
    const projects = [noticing("shop"), QUIET];
    expect(await new ServiceCheckup(bench.machine(RUNNING)).examine({ projects })).toEqual([
      { name: "service", status: "ok", seen: "The service is installed and running, as process 4711." },
    ]);
  });
});

describe("a look at how the service starts boros", () => {
  const listFromBeforeTheLauncher = () =>
    propertyList({
      label: SERVICE_LABEL,
      arguments: [
        "/opt/node/bin/node",
        "/boros/packages/cli/bin/boros.mjs",
        "serve",
        ...flagsThatNameDataFolder(),
      ],
      path: "/usr/bin:/bin",
      workingDirectory: join(bench.folder, "data"),
      logFile: join(bench.folder, "data", "service.log"),
    });

  it("warns of a service that does not start through the launcher, beside what is ok, and boros can work", async () => {
    installed(listFromBeforeTheLauncher());

    const findings = await new ServiceCheckup(bench.machine(RUNNING)).examine(NONE);

    expect(findings).toEqual([
      { name: "service", status: "ok", seen: "The service is installed and running, as process 4711." },
      warningOfServiceWithoutLauncher(),
    ]);
    expect(canWork(findings)).toBe(true);
  });

  it("warns beside what is wrong with the service", async () => {
    installed(listFromBeforeTheLauncher());

    const stopped = await new ServiceCheckup(bench.machine()).examine(NONE);
    const withoutItsVariable = await new ServiceCheckup(bench.machine(RUNNING)).examine(SIGNED);

    for (const findings of [stopped, withoutItsVariable]) {
      expect(findings).toEqual([
        expect.objectContaining({ status: "wrong" }),
        warningOfServiceWithoutLauncher(),
      ]);
    }
  });

  it("warns of a launcher of another data folder than the one the service works in", async () => {
    installed(
      listFromBeforeTheLauncher().replace("/boros/packages/cli/bin/boros.mjs", "/other/service-launcher.mts"),
    );

    expect(await new ServiceCheckup(bench.machine(RUNNING)).examine(NONE)).toContainEqual(
      warningOfServiceWithoutLauncher(),
    );
  });
});
