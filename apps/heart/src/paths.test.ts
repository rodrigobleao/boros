import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../test/temp";
import { borosPaths, dataDir, processPaths } from "./paths";

function withConfig(yaml: string | null) {
  const dir = tempDir("paths");
  const file = join(dir, "config.yaml");
  if (yaml !== null) writeFileSync(file, yaml);
  return { dir, file };
}

describe("borosPaths", () => {
  it("takes the data and projects folders from the config file", () => {
    const { file } = withConfig("dataDir: /Volumes/Env/boros-home\ndevRoot: /Volumes/Env/Dev\n");
    const paths = borosPaths({ BOROS_CONFIG: file });
    expect(paths.home).toBe("/Volumes/Env/boros-home");
    expect(paths.db).toBe("/Volumes/Env/boros-home/state.db");
    expect(paths.devRoot).toBe("/Volumes/Env/Dev");
    expect(paths.settingsRepo).toBe("/Volumes/Env/Dev/boros-settings");
    expect(paths.prey).toBe("/Volumes/Env/Dev/boros-prey");
  });

  it("lets a BOROS_* variable override its key of the config file", () => {
    const { file } = withConfig("dataDir: /Volumes/Env/boros-home\ndevRoot: /Volumes/Env/Dev\n");
    const paths = borosPaths({ BOROS_CONFIG: file, BOROS_HOME: "/elsewhere" });
    expect(paths.home).toBe("/elsewhere");
    expect(paths.devRoot).toBe("/Volumes/Env/Dev");
  });

  it("defaults to ~/.boros and ~/Dev with neither variables nor a config file", () => {
    const { file } = withConfig(null);
    const paths = borosPaths({ BOROS_CONFIG: file });
    expect(paths.home).toBe(join(homedir(), ".boros"));
    expect(paths.devRoot).toBe(join(homedir(), "Dev"));
  });

  it("expands ~ in the config file", () => {
    const { file } = withConfig("dataDir: ~/boros-data\n");
    expect(borosPaths({ BOROS_CONFIG: file }).home).toBe(join(homedir(), "boros-data"));
  });

  it("keeps the heart's logs in ~/Library/Logs/boros whatever the data folder", () => {
    const { file } = withConfig("dataDir: /Volumes/Env/boros-home\n");
    expect(borosPaths({ BOROS_CONFIG: file }).heartLogs).toBe(join(homedir(), "Library/Logs/boros"));
  });

  it.each([
    ["bad YAML", "dataDir: [unclosed\n", /not valid YAML/],
    ["an unknown key", "dataDir: /a\nhome: /b\n", /home/],
    ["a relative path", "devRoot: Dev\n", /devRoot: must be an absolute path/],
    ["a list instead of a map", "- /a\n", /expected object/],
  ])("fails with the file and the problem for %s", (_, yaml, problem) => {
    const { file } = withConfig(yaml);
    expect(() => borosPaths({ BOROS_CONFIG: file })).toThrow(file);
    expect(() => borosPaths({ BOROS_CONFIG: file })).toThrow(problem);
  });

  it("fails on an invalid config file even when variables override every key", () => {
    const { file } = withConfig("dataDir: relative\n");
    expect(() => borosPaths({ BOROS_CONFIG: file, BOROS_HOME: "/h", BOROS_DEV_ROOT: "/d" })).toThrow(
      /invalid boros config/,
    );
  });
});

describe("processPaths", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("resolves once: a later edit of the config file, even an invalid one, changes nothing until a restart", () => {
    const { file } = withConfig("dataDir: /Volumes/Env/boros-home\n");
    vi.stubEnv("BOROS_CONFIG", file);
    vi.stubEnv("BOROS_HOME", undefined);
    const first = processPaths();
    expect(first.db).toBe("/Volumes/Env/boros-home/state.db");
    writeFileSync(file, "dataDir: relative\n");
    expect(processPaths()).toBe(first);
    expect(() => borosPaths()).toThrow(/invalid boros config/);
  });
});

describe("dataDir", () => {
  it("says where the data folder came from: env, plist, config, then the default", () => {
    const { file } = withConfig("dataDir: /from/config\n");
    const env = { BOROS_CONFIG: file };
    expect(dataDir({ ...env, BOROS_HOME: "/from/env" }, "/from/plist")).toEqual({
      home: "/from/env",
      source: "env",
    });
    expect(dataDir(env, "/from/plist")).toEqual({ home: "/from/plist", source: "plist" });
    expect(dataDir(env)).toEqual({ home: "/from/config", source: "config" });
    expect(dataDir({ BOROS_CONFIG: withConfig(null).file })).toEqual({
      home: join(homedir(), ".boros"),
      source: "default",
    });
  });
});
