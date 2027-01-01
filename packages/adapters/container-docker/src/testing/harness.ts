import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type Container, ContainerSchema, type GateRequest } from "@boros/application";
import { type ExecResult, type HeldCommand, OUTPUT_FILE, runCommand } from "@boros/jobs";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { onTestFailed, onTestFinished } from "vitest";
import { containerFor, containerNameOf } from "../container.ts";
import { TEST_IMAGE } from "./image.ts";

const ASK_DOCKER_AGAIN_MS = 50;

/** What a test asks of a container: parts of the container of a project, a time limit, variables, the change of a stream. */
export type Asked = Partial<Container> & {
  timeoutMs?: number;
  environment?: Record<string, string>;
  patch?: string;
  tree?: string;
};

export type Harness = ReturnType<typeof harness>;

/**
 * What the tests of real containers share: a folder that holds the files of a stream as the export
 * of a workspace leaves them, something of the machine that no container is given, and the way to
 * run a shell script in a container as a gate would be run.
 */
export function harness() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-container-")));
  const tree = join(root, "tree");
  mkdirSync(join(tree, "src"), { recursive: true });
  writeFileSync(join(tree, "README.md"), "A shop.\n");
  writeFileSync(join(tree, "src", "price.txt"), "10\n");
  const secret = join(root, "secret-of-the-machine.txt");
  writeFileSync(secret, "a key\n");
  const stream = StreamIdSchema.parse("stream-1");
  let jobs = 0;

  function requestFor(parts: Asked): GateRequest {
    const { timeoutMs: _, environment, patch, tree: mounted = tree, ...container } = parts;
    return {
      ref: { stream, id: EffectIdSchema.parse(`round-${jobs}`) },
      workspace: { stream, path: tree },
      repository: join(root, "shop.git"),
      gates: [],
      environment: environment ?? {},
      inContainer: { container: ContainerSchema.parse({ image: TEST_IMAGE, ...container }), tree: mounted },
      ...(patch === undefined ? {} : { patch }),
    };
  }

  /** The folder of the job that the next command gets, and a new folder for a job that a test runs by itself. */
  const nextFolder = () => join(root, "jobs", `job-${jobs + 1}`);
  const newFolder = () => join(root, "jobs", `job-${++jobs}`);

  /** Starts a shell script in a container as a gate would be, and answers its folder and how it will end. */
  function started(
    script: string,
    parts: Asked = {},
  ): { dir: string; ended: Promise<ExecResult | undefined> } {
    const dir = newFolder();
    return { dir, ended: runCommand(dir, holdScript(script, parts, dir), 50) };
  }

  function holdScript(script: string, parts: Asked, dir: string): HeldCommand {
    const request = requestFor(parts);
    const spec = {
      program: "sh",
      args: ["-c", script],
      cwd: root,
      env: { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "", ...request.environment },
      timeoutMs: parts.timeoutMs ?? 20_000,
    };
    return containerFor(request)(spec, dir);
  }

  /** Runs a shell script in a container to its end, and answers how it ended and what it printed. */
  async function inContainer(script: string, parts: Asked = {}) {
    const { dir, ended } = started(script, parts);
    const result = await ended;
    const output = existsSync(join(dir, OUTPUT_FILE)) ? readFileSync(join(dir, OUTPUT_FILE), "utf8") : "";
    return { result, output, dir };
  }

  return {
    root,
    tree,
    secret,
    requestFor,
    nextFolder,
    newFolder,
    holdScript,
    started,
    inContainer,
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** Whether the container of a job is there, running or not. */
export function isThere(dir: string): boolean {
  const args = ["ps", "--all", "--quiet", "--filter", `name=^${containerNameOf(dir)}$`];
  return execFileSync("docker", args, { encoding: "utf8" }).trim() !== "";
}

export async function until(holds: () => boolean): Promise<void> {
  const waitedFor = `The test was still waiting for this to hold: ${holds.toString()}`;
  let held = false;
  let ended = false;
  onTestFinished(() => {
    ended = true;
  });
  onTestFailed(() => {
    if (!held) throw new Error(waitedFor);
  });
  while (!ended && !holds()) await sleep(ASK_DOCKER_AGAIN_MS);
  if (ended) throw new Error(waitedFor);
  held = true;
}
