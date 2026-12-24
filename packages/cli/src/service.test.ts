import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, USAGE } from "./constants.ts";
import { DEFAULT_LISTEN } from "./serve.ts";
import { agentOf, LAUNCHCTL, LOAD_TRIES, SERVICE_LABEL, SERVICE_LOG_FILE } from "./service.ts";
import { serviceBench, UID } from "./testing/service-bench.ts";

const BOROS = join(import.meta.dirname, "..", "bin", "boros.mjs");
const bench = serviceBench();
const run = bench.run;
const AGENT = () => bench.agent();

function strings(list: string, key: string): string[] {
  const block = new RegExp(
    `<key>${key}</key>\\s*(?:<array>([\\s\\S]*?)</array>|<string>([^<]*)</string>)`,
  ).exec(list);
  const body = block?.[1] ?? block?.[2] ?? "";
  return [...body.matchAll(/<string>([^<]*)<\/string>/g)]
    .map((m) => m[1] ?? "")
    .concat(block?.[2] ? [block[2]] : []);
}

describe("the program that talks to the system", () => {
  it("is launchctl", () => {
    expect(LAUNCHCTL).toBe("/bin/launchctl");
  });
});

describe("service install", () => {
  it("writes the agent, unloads an older one, sees that launchd forgot it and loads it", () => {
    expect(run("install")).toBe(EXIT_OK);
    expect(bench.calls()).toEqual([
      `bootout gui/${UID}/${SERVICE_LABEL}`,
      `print gui/${UID}/${SERVICE_LABEL}`,
      `bootstrap gui/${UID} ${AGENT()}`,
    ]);
    expect(bench.paused).toEqual([]);
    const list = readFileSync(AGENT(), "utf8");
    expect(list).toContain(`<string>${SERVICE_LABEL}</string>`);
    expect(strings(list, "ProgramArguments")).toEqual([
      "/opt/node/bin/node",
      "--disable-warning=ExperimentalWarning",
      BOROS,
      "serve",
      "--data",
      join(bench.folder, "data"),
      "--project",
      join(bench.folder, "project.json"),
      "--listen",
      DEFAULT_LISTEN,
    ]);
    expect(list).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(list).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
    expect(strings(list, "WorkingDirectory")).toEqual([join(bench.folder, "data")]);
    const log = join(bench.folder, "data", SERVICE_LOG_FILE);
    expect(strings(list, "StandardOutPath")).toEqual([log]);
    expect(strings(list, "StandardErrorPath")).toEqual([log]);
    expect(existsSync(join(bench.folder, "data"))).toBe(true);
    expect(bench.said).toEqual([`the service is installed: ${AGENT()}`]);
  });

  it("makes every path absolute, keeps the policy and every project, and the address given", () => {
    const cwd = process.cwd();
    const a = relative(cwd, bench.project("a.json"));
    const b = relative(cwd, bench.project("b.json"));
    run("install", {
      dataDir: "relative-data",
      policyFile: "policy.yaml",
      projectFiles: [a, b],
      listen: "0.0.0.0:9000",
    });
    const args = strings(readFileSync(AGENT(), "utf8"), "ProgramArguments").slice(3);
    expect(args).toEqual([
      "serve",
      "--data",
      join(cwd, "relative-data"),
      "--policy",
      join(cwd, "policy.yaml"),
      "--project",
      join(cwd, a),
      "--project",
      join(cwd, b),
      "--listen",
      "0.0.0.0:9000",
    ]);
    rmSync(join(cwd, "relative-data"), { recursive: true, force: true });
  });

  it("installed again leaves one file and one agent, with the newer settings", () => {
    run("install", { listen: "127.0.0.1:1111" });
    run("install", { listen: "127.0.0.1:2222" });
    expect(readdirSync(join(bench.home, "Library", "LaunchAgents"))).toEqual([`${SERVICE_LABEL}.plist`]);
    const list = readFileSync(AGENT(), "utf8");
    expect(list).toContain("127.0.0.1:2222");
    expect(list).not.toContain("127.0.0.1:1111");
    expect(bench.calls().filter((call) => call.startsWith("bootout"))).toHaveLength(2);
    expect(bench.calls().filter((call) => call.startsWith("bootstrap"))).toHaveLength(2);
  });

  it("escapes what the list holds", () => {
    const data = join(bench.folder, "a&b<c>");
    run("install", { dataDir: data });
    const list = readFileSync(AGENT(), "utf8");
    expect(list).toContain("a&amp;b&lt;c&gt;");
    expect(list).not.toContain("a&b<c>");
    run("status", { dataDir: data }, { print: { code: 0, out: "state = running" } });
    expect(bench.said.at(-1)).toBe(`log: ${join(data, SERVICE_LOG_FILE)}`);
  });

  it("writes PATH and no other variable of the environment", () => {
    process.env["A_SECRET"] = "hunter2";
    process.env["OTHER_SECRET"] = "s3cret-value";
    try {
      run("install");
    } finally {
      delete process.env["A_SECRET"];
      delete process.env["OTHER_SECRET"];
    }
    const list = readFileSync(AGENT(), "utf8");
    expect(list).not.toContain("hunter2");
    expect(list).not.toContain("s3cret-value");
    expect(list).toMatch(
      /<key>EnvironmentVariables<\/key>\s*<dict>\s*<key>PATH<\/key>\s*<string>\/usr\/bin:\/bin<\/string>\s*<\/dict>/,
    );
    expect(list.match(/<key>/g)).toHaveLength(9);
  });

  it("writes no environment when there is no PATH", () => {
    run("install", {}, {}, "darwin", null);
    expect(readFileSync(AGENT(), "utf8")).not.toContain("EnvironmentVariables");
  });

  it("does not write the secret that a project names, even when it is set: any program of the owner reads the file", () => {
    const file = join(bench.folder, "signed.json");
    const notices = { url: "https://example.com/notices", secretVariable: "SHOP_NOTICES_SECRET" };
    writeFileSync(file, JSON.stringify({ repository: join(bench.folder, "repository.git"), notices }));
    vi.stubEnv("SHOP_NOTICES_SECRET", "the-signing-secret");
    try {
      expect(agentOf(bench.machine()).variables).toEqual([]);
      expect(run("install", { projectFiles: [file] })).toBe(EXIT_OK);
    } finally {
      vi.unstubAllEnvs();
    }
    const list = readFileSync(AGENT(), "utf8");
    expect(agentOf(bench.machine())).toEqual({ file: AGENT(), variables: ["PATH"] });
    expect(list).not.toContain("SHOP_NOTICES_SECRET");
    expect(list).not.toContain("the-signing-secret");
  });

  it("takes an agent that was not loaded as no error", () => {
    expect(run("install", {}, { bootout: { code: 3 } })).toBe(EXIT_OK);
    expect(run("install", {}, { bootout: { code: 113 } })).toBe(EXIT_OK);
  });

  it("fails when launchctl refuses to unload, or to load", () => {
    expect(run("install", {}, { bootout: { code: 5, err: "denied" } })).toBe(EXIT_FAILED);
    expect(bench.complained).toEqual(["boros: could not unload the service: denied"]);
    bench.complained = [];
    bench.said = [];
    expect(run("install", {}, { bootstrap: { code: 5, err: "no good" } })).toBe(EXIT_FAILED);
    expect(bench.complained).toEqual(["boros: could not load the service: no good"]);
    expect(bench.said).toEqual([]);
    expect(bench.calls().filter((call) => call.startsWith("bootstrap"))).toHaveLength(LOAD_TRIES);
  });

  it("says the exit status when launchctl says nothing", () => {
    expect(run("install", {}, { bootstrap: { code: 7 } })).toBe(EXIT_FAILED);
    expect(bench.complained).toEqual(["boros: could not load the service: launchctl ended with 7"]);
    expect(bench.calls().filter((call) => call.startsWith("bootstrap"))).toHaveLength(LOAD_TRIES);
  });

  it("refuses a project whose repository is a relative path, and changes nothing", () => {
    const file = bench.project("relative.json", "shop.git");
    expect(run("install", { projectFiles: [file] })).toBe(EXIT_FAILED);
    expect(bench.complained).toEqual([
      `boros: the repository of ${file} is a relative path, and the service does not start where you are: write it as an absolute path`,
    ]);
    expect(bench.calls()).toEqual([]);
    expect(existsSync(AGENT())).toBe(false);
    expect(existsSync(join(bench.folder, "data"))).toBe(false);
  });

  it("refuses a project file that cannot be read, or names no repository", () => {
    const missing = join(bench.folder, "missing.json");
    expect(run("install", { projectFiles: [missing] })).toBe(EXIT_FAILED);
    expect(bench.complained[0]).toBe(
      `boros: cannot read the project file ${missing}: Error: ENOENT: no such file or directory, open '${missing}'`,
    );
    writeFileSync(join(bench.folder, "none.json"), "{}");
    expect(run("install", { projectFiles: [join(bench.folder, "none.json")] })).toBe(EXIT_FAILED);
    expect(bench.complained[1]).toBe(
      `boros: the project file ${join(bench.folder, "none.json")} names no repository`,
    );
    expect(bench.calls()).toEqual([]);
  });

  it("answers the usage error without a project, and changes nothing", () => {
    expect(run("install", { projectFiles: [] })).toBe(EXIT_USAGE);
    expect(bench.complained).toEqual([USAGE.trimEnd()]);
    expect(bench.calls()).toEqual([]);
    expect(readdirSync(bench.home)).toEqual([]);
    expect(existsSync(join(bench.folder, "data"))).toBe(false);
  });
});

describe("service remove", () => {
  it("unloads the agent and deletes the file, and again finds nothing to remove", () => {
    run("install");
    bench.said = [];
    expect(run("remove")).toBe(EXIT_OK);
    expect(bench.calls().at(-1)).toBe(`bootout gui/${UID}/${SERVICE_LABEL}`);
    expect(existsSync(AGENT())).toBe(false);
    expect(bench.said).toEqual(["the service is removed"]);
    bench.said = [];
    expect(run("remove", {}, { bootout: { code: 3 } })).toBe(EXIT_OK);
    expect(bench.said).toEqual(["there was nothing to remove"]);
  });

  it("succeeds when nothing was installed", () => {
    expect(run("remove", {}, { bootout: { code: 113 } })).toBe(EXIT_OK);
    expect(bench.said).toEqual(["there was nothing to remove"]);
  });

  it("fails and keeps the file when launchctl refuses", () => {
    run("install");
    expect(run("remove", {}, { bootout: { code: 5, err: "denied" } })).toBe(EXIT_FAILED);
    expect(existsSync(AGENT())).toBe(true);
    expect(bench.complained).toEqual(["boros: could not unload the service: denied"]);
  });
});

describe("service status", () => {
  it("says not installed, and only reads", () => {
    expect(run("status")).toBe(EXIT_OK);
    expect(bench.said).toEqual(["the service is not installed"]);
    expect(bench.calls()).toEqual([]);
    expect(readdirSync(bench.home)).toEqual([]);
  });

  it("says installed and running, with the pid, for how long and the log", () => {
    run("install");
    bench.said = [];
    const out = "gui/501/dev.boros.serve = {\n\tstate = running\n\tpid = 4242\n}";
    expect(run("status", {}, { print: { code: 0, out } })).toBe(EXIT_OK);
    expect(bench.calls().at(-1)).toBe(`print gui/${UID}/${SERVICE_LABEL}`);
    expect(bench.said).toEqual([
      "the service is installed and running",
      "pid: 4242",
      "running for 5 minutes",
      `log: ${join(bench.folder, "data", SERVICE_LOG_FILE)}`,
    ]);
  });

  it("says installed and running without a pid when launchctl shows none", () => {
    run("install");
    bench.said = [];
    run("status", {}, { print: { code: 0, out: "state = running" } });
    expect(bench.said).toEqual([
      "the service is installed and running",
      `log: ${join(bench.folder, "data", SERVICE_LOG_FILE)}`,
    ]);
  });

  it("says installed and not running when the state is another", () => {
    run("install");
    bench.said = [];
    run("status", {}, { print: { code: 0, out: "state = waiting\npid = 1" } });
    expect(bench.said).toEqual(["the service is installed and not running"]);
  });

  it("says installed and not running when launchctl does not know the service", () => {
    run("install");
    bench.said = [];
    run("status", {}, { print: { code: 113, out: "state = running" } });
    expect(bench.said).toEqual(["the service is installed and not running"]);
  });

  it("shows no log when the file of the agent does not say where it is", () => {
    run("install");
    writeFileSync(AGENT(), "<plist></plist>");
    bench.said = [];
    run("status", {}, { print: { code: 0, out: "state = running" } });
    expect(bench.said).toEqual(["the service is installed and running"]);
  });
});
