import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { ContainerRunSchema, dockerArgsFor } from "./command-line.ts";
import { COULD_NOT_RUN, DOCKER, DOCKER_TIMEOUT_MS, KILLED } from "./constants.ts";

/**
 * The program that runs one command in a container: `node container-main.ts <file>`, where the file
 * says which container. It ends as the command ended, and what the command printed goes where the
 * output of this process goes.
 *
 * It holds the input of the container open and writes nothing to it. That pipe is the lifeline of
 * the container: it closes when this process ends, also when it is killed, and the container ends
 * with it.
 */
const run = ContainerRunSchema.parse(JSON.parse(readFileSync(process.argv.at(-1) ?? "", "utf8")));

// What an earlier try in the same folder left behind: a job never has more than one container.
spawnSync(DOCKER, ["rm", "--force", run.name], { stdio: "ignore", timeout: DOCKER_TIMEOUT_MS });

const docker = spawn(DOCKER, dockerArgsFor(run), {
  stdio: ["pipe", "inherit", "inherit"],
  env: { ...process.env, ...run.variables },
});
docker.once("error", (error) => {
  process.stderr.write(`The container could not be started: ${error.message}\n`);
  process.exit(COULD_NOT_RUN);
});
docker.once("exit", (code) => process.exit(code ?? KILLED));
