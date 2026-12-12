import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SETTINGS_SECTION_NAMES, SettingsSchema } from "@boros/shared";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { tempDir } from "../../test/temp";
import { assembleDefaults, readDefaults } from "./defaults-loader";
import { SettingsStore } from "./store";

const root = join(import.meta.dirname, "../../../..");
const brain = join(root, "brain");

describe("settings assembled from one file per section (HEART-175)", () => {
  it("assembles brain/defaults.d into today's brain/defaults.yaml", () => {
    const whole = YAML.parse(readFileSync(join(brain, "defaults.yaml"), "utf8"));
    expect(assembleDefaults(join(brain, "defaults.d"))).toEqual(whole);
  });

  it("has a schema file and a defaults file for every section of SettingsSchema", () => {
    expect(SETTINGS_SECTION_NAMES).toEqual(Object.keys(SettingsSchema.shape));
    const missing = SETTINGS_SECTION_NAMES.flatMap((s) => [
      ...(existsSync(join(root, "packages/shared/src/settings", `${s}.ts`)) ? [] : [`settings/${s}.ts`]),
      ...(existsSync(join(brain, "defaults.d", `${s}.yaml`)) ? [] : [`defaults.d/${s}.yaml`]),
    ]);
    expect(missing).toEqual([]);
  });

  it("loads the store's defaults from the section files", () => {
    const dir = tempDir("defaults-loader");
    const store = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(dir, "settings.yaml"),
      changelogFile: join(dir, "changelog.jsonl"),
    });
    expect(store.defaults()).toEqual(
      SettingsSchema.parse(YAML.parse(readFileSync(join(brain, "defaults.yaml"), "utf8"))),
    );
  });

  it("orders the sections as the schema's registry does", () => {
    expect(Object.keys(assembleDefaults(join(brain, "defaults.d")))).toEqual(
      SETTINGS_SECTION_NAMES.filter((s) => existsSync(join(brain, "defaults.d", `${s}.yaml`))),
    );
  });

  it("refuses a file that names no settings section", () => {
    const dir = tempDir("defaults-loader");
    writeFileSync(join(dir, "web.yaml"), "port: 7414\n");
    writeFileSync(join(dir, "nosuchsection.yaml"), "x: 1\n");
    expect(() => assembleDefaults(dir)).toThrow(
      /nosuchsection\.yaml: "nosuchsection" is not a settings section/,
    );
  });

  it("refuses a section defined by two files", () => {
    const dir = tempDir("defaults-loader");
    writeFileSync(join(dir, "web.yaml"), "port: 7414\n");
    writeFileSync(join(dir, "web.yml"), "port: 7415\n");
    expect(() => assembleDefaults(dir)).toThrow(/section "web" is defined by two files/);
  });

  it("names the file of a section that does not parse", () => {
    const dir = tempDir("defaults-loader");
    writeFileSync(join(dir, "web.yaml"), "port: [7414\n");
    expect(() => assembleDefaults(dir)).toThrow(/web\.yaml: /);
  });

  it("reads a defaults file as it is when no defaults.d folder is beside it", () => {
    const dir = tempDir("defaults-loader");
    writeFileSync(join(dir, "defaults.yaml"), "web:\n  port: 8000\n");
    expect(readDefaults(join(dir, "defaults.yaml"))).toEqual({ web: { port: 8000 } });
  });

  it("prefers the defaults.d folder beside a defaults file", () => {
    const dir = tempDir("defaults-loader");
    writeFileSync(join(dir, "defaults.yaml"), "web:\n  port: 8000\n");
    mkdirSync(join(dir, "defaults.d"));
    writeFileSync(join(dir, "defaults.d", "web.yaml"), "port: 9000\n");
    expect(readDefaults(join(dir, "defaults.yaml"))).toEqual({ web: { port: 9000 } });
  });
});
