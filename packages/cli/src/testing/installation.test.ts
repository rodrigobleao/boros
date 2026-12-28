import { describe, expect, it } from "vitest";
import { settingsFrom } from "../installation/settings.ts";
import { installTestProject, scenarioSettings, TEST_POLICY_FILE } from "./installation.ts";

describe("the settings of a scenario", () => {
  it("have no floor on the disk, so that a scenario does not depend on how full the machine is", async () => {
    expect(scenarioSettings({}).policy.disk.floorGigabytes).toBe(0);
    expect(scenarioSettings({ maxConcurrentStreams: 2 }).policy.maxConcurrentStreams).toBe(2);
    expect(TEST_POLICY_FILE).toContain("disk:\n  floorGigabytes: 0\n");
    const installed = await installTestProject();
    try {
      expect(installed.settings.policy.disk.floorGigabytes).toBe(0);
    } finally {
      installed.remove();
    }
  });

  it("keep a floor that the scenario names, as its policy file would", () => {
    expect(scenarioSettings({ disk: { floorGigabytes: 7 } })).toEqual(
      settingsFrom({ disk: { floorGigabytes: 7 } }),
    );
  });
});
