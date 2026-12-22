import { MS_PER_SECOND } from "@boros/kernel";

/** The program that runs containers. */
export const DOCKER = "docker";

/** Where the files of the stream are, inside the container, for reading only. */
export const SOURCE = "/src";

/** Where the change of the stream is, inside the container: one file, for reading only. */
export const PATCH = "/src.patch";

/**
 * Where the commands work, on a copy of those files, and the home of a user that the image gives
 * none. Every image has a temporary folder that any user may write, so no image has to be made for
 * boros.
 */
export const WORK = "/tmp/boros/work";
export const HOME = "/tmp/boros/home";

/** Who runs the commands when boros itself is run by the administrator: the user that every image has for nobody. */
export const NOBODY = "65534:65534";

/**
 * The most processes that one gate may have at a time. It is room for a test runner with all its
 * workers, and an end to a program that only multiplies.
 */
export const PIDS_LIMIT = 4_096;

/** The file, in the folder of the job, that says which container to run. It stays there as evidence. */
export const RUN_FILE = "container.json";

/** How Docker exits when it could not run the container at all. A program in the container may exit with anything else. */
export const COULD_NOT_RUN = 125;

/** How a process that was killed is said to have ended, as a shell says it. */
export const KILLED = 137;

/** How long Docker may take to answer a question about itself, or to remove a container. */
export const DOCKER_TIMEOUT_MS = 30 * MS_PER_SECOND;

/** How many characters of the name of a container come from the folder of its job. */
export const NAME_CHARS = 24;

/**
 * The variables that tell the Docker client which Docker to talk to. A gate gets almost nothing of
 * the environment of boros, and the client that starts its container has to find the same Docker
 * that boros does.
 */
export const DOCKER_VARIABLES = [
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "DOCKER_CONFIG",
  "DOCKER_CERT_PATH",
  "DOCKER_TLS_VERIFY",
];
