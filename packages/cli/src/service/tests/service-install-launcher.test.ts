import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CommitIdSchema, InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT_FAILED, EXIT_OK } from "../../constants.ts";
import { type LauncherBench, openLauncherBench } from "../../testing/launcher-bench.ts";
import { serviceBench } from "../../testing/service-bench.ts";
import { RUNTIME_OF_THIS_BOROS } from "../../updates/self-updates.ts";
import { keepUnprovenVersion, readUnprovenVersion } from "../../updates/unproven-version.ts";
import { openTrialOfUpdate, readTrialOfUpdate } from "../../updates/update-trial.ts";
import { agentOf } from "../service.ts";
import { logFileOf, programArgumentsOf, serviceFilesOf } from "../service-plist.ts";

const SOURCE_OF_LAUNCHER = join(import.meta.dirname, "..", "service-launcher.ts");

const service = serviceBench();
const folderOfData = () => join(service.folder, "data");
const installedLauncher = () => join(folderOfData(), "service-launcher.mts");
const listOfService = () => readFileSync(service.agent(), "utf8");

let versions: LauncherBench;
beforeEach(() => {
  versions = openLauncherBench();
});
afterEach(() => versions.remove());

describe("the launcher that service install puts in the data folder", () => {
  it("is what the property list starts, and it serves with the flags of the installation", async () => {
    versions.writeVersion(versions.runtime, { serve: "process.exitCode = 5;" });
    const policyFile = join(service.folder, "policy.yaml");
    expect(service.run("install", { policyFile, listen: "127.0.0.1:9000" })).toBe(EXIT_OK);
    const [, ...words] = programArgumentsOf(listOfService());
    expect(words.filter((word) => word === RUNTIME_OF_THIS_BOROS.folder)).toHaveLength(1);
    const ofStandIn = words.map((word) => (word === RUNTIME_OF_THIS_BOROS.folder ? versions.runtime : word));

    const { ended, printed } = versions.start([process.execPath, ...ofStandIn]);

    expect(await ended).toBe(5);
    expect(printed.errorOutput).toBe("");
    const flags = ["--data", folderOfData(), "--policy", policyFile];
    const project = join(service.folder, "project.json");
    expect(JSON.parse(printed.output)).toEqual([
      `${versions.runtime}: boros.mjs`,
      ["--disable-warning=ExperimentalWarning"],
      ["serve", ...flags, "--project", project, "--listen", "127.0.0.1:9000"],
    ]);
  });

  it("leaves the address, the data folder, the policy and the log to be read in the property list", () => {
    const policyFile = join(service.folder, "policy.yaml");
    service.run("install", { policyFile, listen: "127.0.0.1:9000" });

    expect(agentOf(service.machine())).toMatchObject({
      listen: "127.0.0.1:9000",
      startsThroughLauncher: true,
    });
    expect(serviceFilesOf(listOfService())).toEqual({ dataDir: folderOfData(), policyFile });
    expect(logFileOf(listOfService())).toBe(join(folderOfData(), "service.log"));
  });

  it("puts a new launcher in the place of the old one, and never writes over it", () => {
    mkdirSync(folderOfData());
    writeFileSync(installedLauncher(), "the launcher of an older boros");
    const fileOfOldLauncher = join(service.folder, "old");
    linkSync(installedLauncher(), fileOfOldLauncher);

    service.run("install");

    expect(readFileSync(installedLauncher(), "utf8")).toBe(readFileSync(SOURCE_OF_LAUNCHER, "utf8"));
    expect(readFileSync(fileOfOldLauncher, "utf8")).toBe("the launcher of an older boros");
    expect(readdirSync(folderOfData())).toEqual(["service-launcher.mts"]);
  });
});

describe("a trial that is open when the service is installed", () => {
  beforeEach(() => {
    mkdirSync(folderOfData());
    openTrialOfUpdate(folderOfData(), {
      folder: "/boros",
      left: CommitIdSchema.parse("a".repeat(40)),
      taken: CommitIdSchema.parse("b".repeat(40)),
      limits: { proveWithinMinutes: 15, maxEndsBeforeProof: 2 },
    });
  });

  it("is closed, since the owner chose the version that the service is installed from", () => {
    expect(service.run("install")).toBe(EXIT_OK);

    expect(readTrialOfUpdate(folderOfData())).toEqual({ kind: "none" });
  });

  it("stays when launchd refuses to unload the service, which then goes on as it was", () => {
    expect(service.run("install", {}, { bootout: { code: 5, err: "denied" } })).toBe(EXIT_FAILED);

    expect(readTrialOfUpdate(folderOfData()).kind).toBe("open");
  });

  it("stays, and no launcher is copied, when the installation is refused", () => {
    expect(service.run("install", { listen: "0.0.0.0:80" })).toBe(EXIT_FAILED);

    expect(readTrialOfUpdate(folderOfData()).kind).toBe("open");
    expect(existsSync(installedLauncher())).toBe(false);
  });
});

describe("the mark of a version that did not prove itself when the service is installed", () => {
  beforeEach(() => {
    mkdirSync(folderOfData());
    keepUnprovenVersion(folderOfData(), {
      commit: CommitIdSchema.parse("b".repeat(40)),
      why: "No pass.",
      whyNotPutBack: "The previous version is missing.",
      since: InstantSchema.parse(1),
    });
  });

  it("is cleared, since the owner chose the version that the service is installed from", () => {
    expect(service.run("install")).toBe(EXIT_OK);

    expect(readUnprovenVersion(folderOfData())).toEqual({ kind: "none" });
  });

  it("stays when launchd refuses to unload the service, which then goes on as it was", () => {
    expect(service.run("install", {}, { bootout: { code: 5, err: "denied" } })).toBe(EXIT_FAILED);

    expect(readUnprovenVersion(folderOfData()).kind).toBe("kept");
  });
});
