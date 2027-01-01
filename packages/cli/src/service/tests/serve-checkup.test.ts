import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installTestProject, TEST_POLICY_FILE, type TestInstallation } from "../../testing/installation.ts";
import { putLinkInPlaceOf } from "../../testing/known-places-bench.ts";

const TIMEOUT_MS = 60_000;
const BOROS = join(import.meta.dirname, "..", "..", "..", "bin", "boros.mjs");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];

const OPEN_PORTS_POLICY_FILE = TEST_POLICY_FILE.replace("gates: open", "gates: open\n  localPorts: true");

let installed: TestInstallation;
let serving: ChildProcess | undefined;
beforeEach(async () => {
  installed = await installTestProject();
  writeFileSync(
    join(installed.folder, "project.json"),
    JSON.stringify({ ...installed.project, repository: "project.git" }),
  );
  writeFileSync(join(installed.folder, "policy.yaml"), OPEN_PORTS_POLICY_FILE);
});
afterEach(() => {
  serving?.kill("SIGKILL");
  serving = undefined;
  installed.remove();
});

const withProject = ["--project", "project.json", "--data", "data", "--policy", "policy.yaml"];

function tokenFor(name: string): string {
  const made = spawnSync(
    process.execPath,
    [...NODE_FLAGS, BOROS, "token", "--data", "data", "--name", name],
    {
      cwd: installed.folder,
      encoding: "utf8",
    },
  );
  expect(made.status).toBe(0);
  return made.stdout.trim();
}

async function startServing(): Promise<string> {
  const child = spawn(
    process.execPath,
    [...NODE_FLAGS, BOROS, "serve", "--listen", "127.0.0.1:0", ...withProject],
    { cwd: installed.folder, stdio: ["ignore", "pipe", "inherit"] },
  );
  serving = child;
  for await (const line of createInterface({ input: child.stdout })) {
    const [, url] = /^listening on (http:\/\/\S+)$/.exec(line) ?? [];
    if (url) return url;
  }
  throw new Error("boros ended before it listened.");
}

describe("the look at the installation of a boros that serves", () => {
  it(
    "says the address that it was told to listen on, and warns of the local ports that its policy opens",
    async () => {
      vi.stubEnv("HOME", installed.folder);
      try {
        const token = tokenFor("ana");
        const url = await startServing();
        const looked = await fetch(`${url}/v1/checkup`, { headers: { authorization: `Bearer ${token}` } });
        expect(looked.status).toBe(200);
        expect(await looked.json()).toMatchObject({
          findings: expect.arrayContaining([
            {
              name: "listen address",
              status: "ok",
              seen: "boros listens on 127.0.0.1:0, which is this machine only: the address that the command line gives with `--listen`.",
            },
            {
              name: "local ports",
              status: "warn",
              seen: expect.stringContaining("the API of this boros among them."),
              advice: expect.stringContaining("`isolation.localPorts`"),
            },
          ]),
        });
      } finally {
        vi.unstubAllEnvs();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "looks at the sandbox that holds its gates as the doctor does, and sends nothing that names a folder",
    async () => {
      writeFileSync(
        join(installed.folder, "policy.yaml"),
        TEST_POLICY_FILE.replace("gates: open", 'gates: sandboxed\n  deniedReadPaths: ["/"]'),
      );
      vi.stubEnv("HOME", installed.folder);
      try {
        const token = tokenFor("ana");
        const url = await startServing();
        const looked = await fetch(`${url}/v1/checkup`, { headers: { authorization: `Bearer ${token}` } });
        expect(looked.status).toBe(200);
        expect(await looked.json()).toMatchObject({
          canWork: false,
          findings: expect.arrayContaining([
            {
              name: "sandbox",
              status: "wrong",
              seen: expect.stringContaining("sandbox"),
              advice: expect.any(String),
            },
          ]),
        });
      } finally {
        vi.unstubAllEnvs();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "says that a folder opened to write is no longer itself once it changed under the boros that serves, with no path in it",
    async () => {
      const folder = realpathSync(installed.folder);
      const cache = join(folder, "cache");
      mkdirSync(cache);
      const opensCache = `gates: open\n  writablePaths: ["${cache}"]`;
      writeFileSync(
        join(installed.folder, "policy.yaml"),
        TEST_POLICY_FILE.replace("gates: open", opensCache),
      );
      vi.stubEnv("HOME", installed.folder);
      try {
        const token = tokenFor("ana");
        const url = await startServing();
        putLinkInPlaceOf(cache, join(folder, "elsewhere"));
        const looked = await fetch(`${url}/v1/checkup`, { headers: { authorization: `Bearer ${token}` } });
        expect(looked.status).toBe(200);
        const sent = await looked.text();
        expect(JSON.parse(sent)).toMatchObject({
          canWork: false,
          findings: expect.arrayContaining([
            {
              name: "folders opened to write",
              status: "wrong",
              seen: "A folder that the policy opens to write no longer leads where it did when boros first saw it: no command that opens it will start.",
              advice:
                "Put the folder back where it was, or, if you moved it, name its real path in the policy, or remove the file that keeps its place to keep the old name, and start boros again.",
            },
          ]),
        });
        expect(sent).not.toContain(folder);
      } finally {
        vi.unstubAllEnvs();
      }
    },
    TIMEOUT_MS,
  );
});
