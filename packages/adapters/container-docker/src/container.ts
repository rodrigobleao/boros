import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type GateRequest, PATCH_VARIABLE } from "@boros/application";
import {
  type ExecSpec,
  type ExecWrapper,
  followPathToItsPlace,
  type HeldCommand,
  nodeJob,
  refuseWhatIsNoRealFile,
  refuseWhatIsNoRealFolder,
} from "@boros/jobs";
import type { ContainerRun } from "./command-line.ts";
import {
  DOCKER,
  DOCKER_TIMEOUT_MS,
  DOCKER_VARIABLES,
  NAME_CHARS,
  NOBODY,
  PATCH,
  RUN_FILE,
} from "./constants.ts";

const CONTAINER_MAIN = fileURLToPath(new URL("./container-main.ts", import.meta.url));

/** What separates the parts of a mount as Docker reads them. A folder with one in its name cannot be told to it. */
const MOUNT_SEPARATORS = /[,"]/;

export type Answered = { readonly ok: boolean; readonly said: string };

/** Asks Docker something, and answers whether it succeeded and the last line of what it said. */
export function docker(args: readonly string[]): Promise<Answered> {
  return new Promise((resolve) => {
    execFile(DOCKER, [...args], { timeout: DOCKER_TIMEOUT_MS }, (error, stdout, stderr) => {
      const said = `${stdout}\n${stderr}\n${error?.message ?? ""}`.trim().split("\n").at(-1) ?? "";
      resolve({ ok: error === null, said });
    });
  });
}

/**
 * Who runs the commands in a container when the project does not say: the user that runs boros, who
 * can read the files of the stream, and never the administrator. A system that has no such numbers,
 * or a boros that the administrator runs, gives the user that every image has for nobody.
 */
export function userFor(uid: number | undefined, gid: number | undefined): string {
  return uid === undefined || gid === undefined || uid === 0 ? NOBODY : `${uid}:${gid}`;
}

/** The name of the container of a job. It is the same each time, so that a container left behind can be found. */
export function containerNameOf(dir: string): string {
  return `boros-${createHash("sha256").update(dir).digest("hex").slice(0, NAME_CHARS)}`;
}

function held(request: GateRequest): NonNullable<GateRequest["inContainer"]> {
  if (!request.inContainer) throw new Error("These gates were not asked to run in a container.");
  return request.inContainer;
}

/** The variables of boros that tell the Docker client which Docker to talk to. */
function ofDocker(): Record<string, string> {
  const set = DOCKER_VARIABLES.flatMap((name) => {
    const value = process.env[name];
    return value === undefined ? [] : [[name, value]];
  });
  return Object.fromEntries(set);
}

/**
 * Says no, and why, when the container of a round of gates cannot be run on this machine: Docker
 * does not answer, or the image is not here. That is nobody's failing check, so it is told before
 * any gate starts and not as the result of one. boros pulls no image: which code runs here is for
 * the owner to decide.
 */
export async function checkContainer(request: GateRequest): Promise<void> {
  const { image } = held(request).container;
  if ((await docker(["image", "inspect", "--format", "{{.Id}}", image])).ok) return;
  const server = await docker(["version", "--format", "{{.Server.Version}}"]);
  if (!server.ok) {
    throw new Error(
      `The gates of the project run in a container, and Docker does not answer. ${server.said}`,
    );
  }
  throw new Error(
    `The image ${image} is not on this machine. boros pulls no image: pull it or build it, and take the stream up again.`,
  );
}

function refuseMountsThatLeadElsewhere(tree: string, patch: string | undefined): () => void {
  const placeOfTree = followPathToItsPlace(tree).place;
  const files = patch === undefined ? [] : [{ path: patch, place: followPathToItsPlace(patch).place }];
  return () => {
    refuseWhatIsNoRealFolder(tree, placeOfTree);
    for (const { path, place } of files) refuseWhatIsNoRealFile(path, place);
  };
}

/**
 * Holds each command of a round of gates in a container of its own. The command works on a copy of
 * the files of the stream, with no network and nothing else of the machine, and what it writes is
 * gone with the container. The container ends with the job that started it, however that ends.
 */
export function containerFor(request: GateRequest): ExecWrapper {
  const { container, tree } = held(request);
  const { patch } = request;
  const odd = [tree, patch ?? ""].find((given) => MOUNT_SEPARATORS.test(given));
  if (odd !== undefined) {
    throw new Error(`${odd} has a comma or a quote in its name, and cannot be given to a container.`);
  }
  // Inside the container the change of the stream is always at the same place, said last so that
  // no variable of the project can name another.
  const told = patch === undefined ? {} : { [PATCH_VARIABLE]: PATCH };
  const makeFolderReady = refuseMountsThatLeadElsewhere(tree, patch);
  return (spec: ExecSpec, dir: string): HeldCommand => {
    const run: ContainerRun = {
      name: containerNameOf(dir),
      image: container.image,
      user: container.user ?? userFor(process.getuid?.(), process.getgid?.()),
      tree,
      prepare: container.prepare.map((command) => [...command]),
      command: [spec.program, ...spec.args],
      patch,
      variables: { ...request.environment, ...told },
      ...(container.memoryMb === undefined ? {} : { memoryMb: container.memoryMb }),
      ...(container.cpus === undefined ? {} : { cpus: container.cpus }),
    };
    mkdirSync(dir, { recursive: true });
    const file = join(dir, RUN_FILE);
    writeFileSync(file, JSON.stringify(run));
    const env = { ...spec.env, ...ofDocker() };
    return { ...spec, ...nodeJob(CONTAINER_MAIN, [file]), env, makeFolderReady };
  };
}

/** Whether this machine can run a container of an image right now: Docker answers, and the image is here. */
export async function containersWork(image: string): Promise<boolean> {
  return (await docker(["image", "inspect", "--format", "{{.Id}}", image])).ok;
}
