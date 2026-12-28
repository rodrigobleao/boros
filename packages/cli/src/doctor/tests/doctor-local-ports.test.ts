import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Installed, IsolationSchema } from "@boros/application";
import { describe, expect, it } from "vitest";
import { SERVICE_LABEL } from "../../service/service.ts";
import { propertyList } from "../../service/service-plist.ts";
import { serviceBench } from "../../testing/service-bench.ts";
import { LocalPortsCheckup } from "../doctor-local-ports.ts";

const bench = serviceBench();

function ports(localPorts: boolean, policyFile?: string): Installed {
  return { projects: [], isolation: IsolationSchema.parse({ localPorts }), policyFile };
}

function serviceInstalled(served: readonly string[], workingDirectory = join(bench.folder, "service")): void {
  mkdirSync(dirname(bench.agent()), { recursive: true });
  const spec = {
    label: SERVICE_LABEL,
    path: undefined,
    workingDirectory,
    logFile: join(workingDirectory, "log"),
  };
  writeFileSync(
    bench.agent(),
    propertyList({ ...spec, arguments: ["node", "boros.mjs", "serve", ...served] }),
  );
}

const NOT_SEEN = {
  name: "local ports",
  status: "absent",
  seen: "No service of boros is installed, and a `boros serve` started by hand is not seen from here: such a boros says whether its policy opens the local ports in its own look, `GET /v1/checkup`.",
};

const CALLS =
  "where the machine is not Linux, what the gates and the runs start may call every service that listens on this machine";
const KNOWINGLY =
  "unless the tests of a project start a server of their own. Keeping the ports open is your choice to make knowingly.";

const SERVED_OPEN = {
  name: "local ports",
  status: "warn",
  seen: `The policy of this boros opens the local ports, and it serves its API: ${CALLS}, the API of this boros among them.`,
  advice: `Set \`isolation.localPorts\` to false in the policy file, or leave it out, and start this boros again, with \`boros service install\` and the same options when it is the service, or with \`boros serve\`, ${KNOWINGLY}`,
};

const SERVICE_CLOSED = {
  name: "local ports",
  status: "ok",
  seen: "The installed service serves the API of boros, and the policy it is started with keeps the local ports closed to the gates and the runs.",
};

describe("a look at the local ports that the policy opens", () => {
  it("names itself", () => {
    expect(new LocalPortsCheckup(false, bench.machine()).about).toBe("local ports");
  });

  it("is absent where no service is installed, and says that a boros served by hand is not seen", async () => {
    const part = new LocalPortsCheckup(false, bench.machine());
    expect(await part.examine(ports(true))).toEqual([NOT_SEEN]);
    expect(await part.examine(ports(false))).toEqual([NOT_SEEN]);
  });

  it("is absent on a system that is not macOS, where no service of boros is, whatever file lies where launchd looks", async () => {
    serviceInstalled(["--policy", join(bench.folder, "open.yaml")]);
    expect(await new LocalPortsCheckup(false, bench.machine({}, "linux")).examine(ports(true))).toEqual([
      NOT_SEEN,
    ]);
  });

  it("judges the policy of a boros that was started as `boros serve`: ok when it keeps the ports closed", async () => {
    const part = new LocalPortsCheckup(true, bench.machine());
    expect(await part.examine(ports(false))).toEqual([
      {
        name: "local ports",
        status: "ok",
        seen: "This boros serves its API, and its policy keeps the local ports closed to the gates and the runs.",
      },
    ]);
    expect(await part.examine({ projects: [], isolation: IsolationSchema.parse({}) })).toMatchObject([
      { status: "ok" },
    ]);
  });

  it("warns where a boros that was started as `boros serve` has a policy that opens the ports", async () => {
    expect(await new LocalPortsCheckup(true, bench.machine()).examine(ports(true))).toStrictEqual([
      SERVED_OPEN,
    ]);
  });

  it("finds nothing when the policy could not be read, whether this boros serves, the service is installed or neither", async () => {
    const unread: Installed = { projects: [] };
    expect(await new LocalPortsCheckup(true, bench.machine()).examine(unread)).toEqual([]);
    expect(await new LocalPortsCheckup(false, bench.machine()).examine(unread)).toEqual([]);
    serviceInstalled(["--policy", join(bench.folder, "open.yaml")]);
    expect(await new LocalPortsCheckup(false, bench.machine()).examine(unread)).toEqual([]);
  });

  it("judges the policy that it read where it is the one that the installed service is started with, and asks launchd nothing", async () => {
    const policy = join(bench.folder, "policy.yaml");
    serviceInstalled(["--data", join(bench.folder, "data"), "--policy", policy]);
    const part = new LocalPortsCheckup(false, bench.machine());
    expect(await part.examine(ports(true, policy))).toEqual([
      {
        name: "local ports",
        status: "warn",
        where: policy,
        seen: `The policy that the installed service is started with opens the local ports, and the service serves the API of boros: ${CALLS}, that API among them.`,
        advice: `Set \`isolation.localPorts\` to false in the policy file, or leave it out, and start the service again with \`boros service install\` and the same options, ${KNOWINGLY}`,
      },
    ]);
    expect(await part.examine(ports(false, policy))).toEqual([SERVICE_CLOSED]);
    expect(bench.calls()).toEqual([]);
  });

  it("takes the policy file of the data folder of the service when it names none, from where launchd starts it", async () => {
    const service = join(bench.folder, "service");
    const part = new LocalPortsCheckup(false, bench.machine());
    serviceInstalled(["--data", "data"], service);
    const ofData = join(service, "data", "policy.yaml");
    expect(await part.examine(ports(true, ofData))).toMatchObject([{ status: "warn", where: ofData }]);
    serviceInstalled([], service);
    const ofDefault = join(service, ".boros", "policy.yaml");
    expect(await part.examine(ports(false, ofDefault))).toEqual([SERVICE_CLOSED]);
    expect(await part.examine(ports(false, ofData))).toMatchObject([{ status: "warn", where: ofDefault }]);
  });

  it("warns that it judges nothing where the installed service is started with another policy file than the one it read", async () => {
    const theirs = join(bench.folder, "theirs.yaml");
    serviceInstalled(["--policy", theirs]);
    const part = new LocalPortsCheckup(false, bench.machine());
    const notJudged = [
      {
        name: "local ports",
        status: "warn",
        where: theirs,
        seen: "The installed service serves the API of boros, and is started with another policy file than the one this look read: whether that policy opens the local ports to the gates and the runs is not judged here.",
        advice:
          "Look again with `--policy` naming the policy file of the service, which this finding names, or install the service again with `boros service install` and the policy file you mean.",
      },
    ];
    expect(await part.examine(ports(false, join(bench.folder, "ours.yaml")))).toEqual(notJudged);
    expect(await part.examine(ports(true, join(bench.folder, "ours.yaml")))).toEqual(notJudged);
    expect(await part.examine(ports(false))).toEqual(notJudged);
  });
});
