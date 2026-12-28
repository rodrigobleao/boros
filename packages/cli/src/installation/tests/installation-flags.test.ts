import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { flagsThatNameInstallation, type InstallationNamed } from "../installation-flags.ts";

const given: InstallationNamed = {
  dataDir: "/data",
  projectFiles: ["/shop.json"],
  policyFile: undefined,
  listen: "127.0.0.1:8787",
};

function valuesAfter(flag: string, flags: readonly string[]): string[] {
  return flags.filter((_word, place) => flags[place - 1] === flag);
}

describe("the flags that name an installation to another boros", () => {
  it("are these and no others when no policy file was given", () => {
    expect(flagsThatNameInstallation(given)).toEqual([
      "--data",
      "/data",
      "--project",
      "/shop.json",
      "--listen",
      "127.0.0.1:8787",
    ]);
  });

  it("name the data folder", () => {
    const flags = flagsThatNameInstallation({ ...given, dataDir: "/other data" });
    expect(valuesAfter("--data", flags)).toEqual(["/other data"]);
  });

  it("name the one project file", () => {
    const flags = flagsThatNameInstallation({ ...given, projectFiles: ["/blog.json"] });
    expect(valuesAfter("--project", flags)).toEqual(["/blog.json"]);
  });

  it("name each of several project files, in their order", () => {
    const flags = flagsThatNameInstallation({ ...given, projectFiles: ["/shop.json", "/blog.json"] });
    expect(valuesAfter("--project", flags)).toEqual(["/shop.json", "/blog.json"]);
  });

  it("name the policy file that was given", () => {
    const flags = flagsThatNameInstallation({ ...given, policyFile: "/policy.yaml" });
    expect(valuesAfter("--policy", flags)).toEqual(["/policy.yaml"]);
  });

  it("say nothing of a policy when no policy file was given", () => {
    expect(flagsThatNameInstallation(given)).not.toContain("--policy");
  });

  it("name the address to listen on, as it was given", () => {
    const flags = flagsThatNameInstallation({ ...given, listen: "[::1]:80" });
    expect(valuesAfter("--listen", flags)).toEqual(["[::1]:80"]);
  });

  it("name each file by its whole path, since the other boros starts in another folder", () => {
    const flags = flagsThatNameInstallation({
      ...given,
      dataDir: "data",
      projectFiles: ["shop.json"],
      policyFile: "policy.yaml",
    });
    expect(valuesAfter("--data", flags)).toEqual([join(process.cwd(), "data")]);
    expect(valuesAfter("--project", flags)).toEqual([join(process.cwd(), "shop.json")]);
    expect(valuesAfter("--policy", flags)).toEqual([join(process.cwd(), "policy.yaml")]);
  });
});
