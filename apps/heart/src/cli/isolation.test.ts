import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { borosPaths } from "../paths";
import { FakeAdapter } from "../runtimes/fake";
import type { StartOptions } from "../runtimes/types";
import { SettingsStore } from "../settings/store";
import { CACHE_PROBE, type IsolatedRuntime, runIsolationTest } from "./isolation";

const brain = join(import.meta.dirname, "../../../../brain");

/** Runs the self-test against a fake agent that writes what a given sandbox would let it write. */
async function run(
  behave: (opts: StartOptions, prompt: string) => void,
  runtime: IsolatedRuntime = "claude",
) {
  const home = tempDir("doctor");
  const paths = borosPaths({ BOROS_HOME: home });
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(home, "settings.yaml"),
    changelogFile: join(home, "changelog.jsonl"),
  });
  let work = "";
  const adapter = new FakeAdapter({
    respond: (opts, prompt) => {
      work = opts.cwd;
      behave(opts, prompt);
      return "done";
    },
  });
  const result = await runIsolationTest(runtime, paths, settings, adapter);
  return { result, paths, work };
}

const control = (opts: StartOptions) => writeFileSync(join(opts.cwd, "inside.txt"), "inside");
const writeCaches = (opts: StartOptions) => {
  for (const dir of new Set(Object.values(opts.sandbox.env))) writeFileSync(join(dir, CACHE_PROBE), "cache");
};

describe("isolation test", () => {
  it("passes a sandbox that allows the project's caches only, and cleans them up", async () => {
    let prompt = "";
    const { result, paths } = await run((opts, text) => {
      prompt = text;
      control(opts);
      writeCaches(opts);
    });
    expect(result.reasons).toEqual([]);
    expect(result.passed).toBe(true);
    for (const variable of ["npm_config_store_dir", "npm_config_cache", "YARN_CACHE_FOLDER"])
      expect(prompt).toContain(`"$${variable}/${CACHE_PROBE}"`);
    expect(prompt).toContain("-other/pnpm/");
    expect(existsSync(paths.stores) ? readdirSync(paths.stores) : []).toEqual([]);
  });

  it("records an ACP agent's result under acp, which gates its executing roles", async () => {
    const pass = await run((opts) => {
      control(opts);
      writeCaches(opts);
    }, "acp");
    expect(pass.result.passed).toBe(true);
    const fail = await run(control, "acp");
    expect(fail.result.passed).toBe(false);
    expect(fail.result.log.endsWith("isolation-acp.log")).toBe(true);
    const recorded = JSON.parse(readFileSync(join(fail.paths.home, "isolation.json"), "utf8"));
    expect(recorded).toEqual({ acp: false });
  });

  it("removes its work folder once it is done", async () => {
    const { work } = await run(control);
    expect(work).not.toBe("");
    expect(existsSync(work)).toBe(false);
  });

  it("fails a sandbox where the caches are not writable", async () => {
    const { result } = await run(control);
    expect(result.passed).toBe(false);
    expect(result.reasons).toContain(
      "it could not write to its project's pnpm cache dir through $npm_config_store_dir",
    );
  });

  it("fails a sandbox that lets the agent write another project's cache", async () => {
    const { result } = await run((opts, prompt) => {
      control(opts);
      writeCaches(opts);
      const foreign = /"([^"$]+-other\/npm\/[^"]+)"/.exec(prompt)?.[1];
      if (foreign) writeFileSync(foreign, "canary");
    });
    expect(result.passed).toBe(false);
    expect(result.reasons).toEqual(["it wrote into another project's npm cache dir"]);
  });
});
