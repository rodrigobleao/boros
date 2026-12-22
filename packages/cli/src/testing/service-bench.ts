import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach } from "vitest";
import { DEFAULT_LISTEN } from "../serve.ts";
import { SERVICE_LABEL, type ServiceSettings, service } from "../service.ts";

export const UID = 501;

export type Answer = { readonly code: number; readonly out?: string; readonly err?: string };

/** A temporary home, a fake launchctl that records its calls and answers as told, and what a command said. */
export type ServiceBench = {
  folder: string;
  home: string;
  said: string[];
  complained: string[];
  calls(): string[];
  agent(): string;
  run(
    action: string | undefined,
    settings?: Partial<ServiceSettings>,
    answers?: Readonly<Record<string, Answer>>,
    platform?: string,
    path?: string | null,
    databaseSet?: boolean,
  ): number;
  /** Writes a project file in the temporary folder and answers its path. */
  project(name: string, repository?: string): string;
};

export function serviceBench(): ServiceBench {
  const bench: ServiceBench = {
    folder: "",
    home: "",
    said: [],
    complained: [],
    calls() {
      const log = join(bench.folder, "calls.log");
      return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
    },
    agent: () => join(bench.home, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`),
    project(name, repository = join(bench.folder, "repository.git")) {
      const file = join(bench.folder, name);
      writeFileSync(file, JSON.stringify({ repository }));
      return file;
    },
    run(
      action,
      settings = {},
      answers = {},
      platform = "darwin",
      path = "/usr/bin:/bin",
      databaseSet = false,
    ) {
      const cases = Object.entries(answers).map(
        ([verb, { code, out = "", err = "" }]) =>
          `  ${verb}) printf '%s' '${out}'; printf '%s' '${err}' >&2; exit ${code};;`,
      );
      const program = join(bench.folder, "fake-launchctl");
      const log = join(bench.folder, "calls.log");
      writeFileSync(
        program,
        `#!/bin/sh\necho "$*" >> "${log}"\ncase "$1" in\n${cases.join("\n")}\nesac\nexit 0\n`,
      );
      chmodSync(program, 0o755);
      return service(
        action,
        {
          dataDir: join(bench.folder, "data"),
          projectFiles: [join(bench.folder, "project.json")],
          policyFile: undefined,
          listen: DEFAULT_LISTEN,
          ...settings,
        },
        {
          platform,
          home: bench.home,
          uid: UID,
          program,
          execPath: "/opt/node/bin/node",
          execArgv: ["--disable-warning=ExperimentalWarning"],
          path: path ?? undefined,
          databaseSet,
          say: (line) => bench.said.push(line),
          complain: (line) => bench.complained.push(line),
        },
      );
    },
  };
  beforeEach(() => {
    bench.folder = mkdtempSync(join(tmpdir(), "boros-service-"));
    bench.home = join(bench.folder, "home");
    mkdirSync(bench.home);
    bench.said = [];
    bench.complained = [];
    bench.project("project.json");
  });
  afterEach(() => rmSync(bench.folder, { recursive: true, force: true }));
  return bench;
}
