import { z } from "zod";
import { HOME, PATCH, PIDS_LIMIT, SOURCE, WORK } from "./constants.ts";

/** One container to run: everything that the program that starts it needs to know. */
export const ContainerRunSchema = z.object({
  /** The name of the container, which is the same every time for the same job. */
  name: z.string().min(1),
  image: z.string().min(1),
  user: z.string().min(1),
  /** The folder of the machine that holds the files to work on. It is mounted for reading only. */
  tree: z.string().min(1),
  /** The file of the machine that holds the change of the stream, when the commands are told of it. */
  patch: z.string().min(1).optional(),
  /** The commands that make the copy ready, and then the command whose result is the result. */
  prepare: z.array(z.array(z.string()).min(1)),
  command: z.array(z.string()).min(1),
  /** The variables that the commands get. Their values travel in the environment, never on a command line. */
  variables: z.record(z.string(), z.string()),
  memoryMb: z.number().optional(),
  cpus: z.number().optional(),
});
export type ContainerRun = z.infer<typeof ContainerRunSchema>;

/** A word of a command as a shell reads it back unchanged, whatever it holds. */
function quoted(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/** A command as one line of a script. It reads nothing, and does not hold the lifeline of the container. */
function line(command: readonly string[]): string {
  return `${command.map(quoted).join(" ")} </dev/null 3<&-`;
}

/**
 * What the container runs. It copies the files to a place of its own, so that nothing it does
 * reaches the files of the machine, makes the copy ready, and becomes the command.
 *
 * The home is the one that the image gives its user, where the tools of the image left what they
 * need to work with no network. A user that the image does not know has none it can write, and gets
 * one of its own.
 *
 * The input of the container is its lifeline. Nothing is ever written to it. It ends when whoever
 * started the container is gone, however that happened, and then everything in the container is
 * ended: a container never outlives the job it belongs to. A shell gives a command in the
 * background no input, so the lifeline is kept under another number first.
 */
export function scriptFor(run: Pick<ContainerRun, "prepare" | "command">): string {
  return [
    "set -e",
    `mkdir -p ${WORK} ${HOME}`,
    `[ -w "$HOME" ] || export HOME=${HOME}`,
    `tar -C ${SOURCE} -cf - . | tar -C ${WORK} -xf -`,
    `cd ${WORK}`,
    "exec 3<&0",
    "( cat <&3 >/dev/null 2>&1; kill -KILL -1 ) &",
    ...run.prepare.map(line),
    `exec ${line(run.command)}`,
  ].join("\n");
}

/** The limits of the container that the project set, as Docker takes them. No swap is given on top of the memory. */
function limitsOf(run: ContainerRun): string[] {
  const memory = run.memoryMb === undefined ? [] : [`${run.memoryMb}m`];
  return [
    ...memory.flatMap((amount) => ["--memory", amount, "--memory-swap", amount]),
    ...(run.cpus === undefined ? [] : ["--cpus", String(run.cpus)]),
  ];
}

/** One thing of the machine that the container may read, and never write. */
function readOnly(source: string, target: string): string[] {
  return ["--mount", `type=bind,source=${source},target=${target},readonly`];
}

/**
 * The arguments that make Docker run the container, and hold it:
 * - no network at all, and nothing of the machine but the files to work on and the file that says
 *   what the stream changes, for reading only;
 * - a user that is not the administrator, with no way to become more than it is;
 * - an image that is already on the machine, and never one that Docker would fetch;
 * - gone when it ends, with everything it wrote.
 */
export function dockerArgsFor(run: ContainerRun): string[] {
  return [
    "run",
    "--rm",
    "--interactive",
    "--init",
    "--pull",
    "never",
    "--name",
    run.name,
    "--network",
    "none",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--pids-limit",
    String(PIDS_LIMIT),
    ...limitsOf(run),
    "--user",
    run.user,
    ...readOnly(run.tree, SOURCE),
    ...(run.patch === undefined ? [] : readOnly(run.patch, PATCH)),
    ...Object.keys(run.variables).flatMap((name) => ["--env", name]),
    run.image,
    "sh",
    "-c",
    scriptFor(run),
  ];
}
