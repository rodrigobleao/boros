import { setTimeout as sleep } from "node:timers/promises";
import type { ProjectConfig } from "@boros/application";
import { MS_PER_MINUTE } from "@boros/kernel";
import { isAncestor } from "./checkout.ts";
import { branchRef, type GitResult, git, gitOutput } from "./git.ts";
import type { Retries } from "./rebase.ts";

/** Where a project is kept besides the repository of boros: the address, and the branch that is the trunk there. */
export type Remote = {
  readonly url: string;
  readonly branch: string;
  /** The program that hands git the secret of the address, when the address asks for one. */
  readonly credentials: readonly string[] | undefined;
};

/** Reading from another machine, or writing to it, may take longer than any work on this one. */
const REMOTE_TIMEOUT_MS = 10 * MS_PER_MINUTE;

const SSH_CONNECT_TIMEOUT_SECONDS = 30;

const SSH_KEEP_ALIVE_INTERVAL_SECONDS = 15;

const SSH_KEEP_ALIVES_UNANSWERED_COUNT = 3;

const HTTP_LOWEST_SPEED_BYTES_PER_SECOND = 1;

const HTTP_LOW_SPEED_TIME_SECONDS = 60;

export type RemoteLimits = {
  readonly connectSeconds: number;
  readonly keepAliveSeconds: number;
  readonly keepAlivesUnanswered: number;
  readonly lowestBytesPerSecond: number;
  readonly lowSpeedSeconds: number;
};

export const REMOTE_LIMITS: RemoteLimits = {
  connectSeconds: SSH_CONNECT_TIMEOUT_SECONDS,
  keepAliveSeconds: SSH_KEEP_ALIVE_INTERVAL_SECONDS,
  keepAlivesUnanswered: SSH_KEEP_ALIVES_UNANSWERED_COUNT,
  lowestBytesPerSecond: HTTP_LOWEST_SPEED_BYTES_PER_SECOND,
  lowSpeedSeconds: HTTP_LOW_SPEED_TIME_SECONDS,
};

/**
 * Where boros keeps what it last read from the remote. Outside the branches, so that no stream and
 * no command about branches takes it for one.
 */
const READ_PREFIX = "refs/boros/remote/";

/**
 * A network that fails for a moment is back in seconds, and two more tries tell that from a remote
 * that will not answer.
 */
// unobservable: duration: a test would wait six seconds to see these waits, and every test brings its own
export const REMOTE_RETRIES: Retries = { pausesMs: [1_000, 5_000], pause: (ms) => sleep(ms) };

/** The remote of a project, when it has one. Its branch has the name of the trunk unless the project says another. */
export function remoteOf(project: ProjectConfig): Remote | undefined {
  const { remote, trunk } = project;
  if (remote === undefined) return undefined;
  return { url: remote.url, branch: remote.branch ?? trunk, credentials: remote.credentials };
}

/** A word as a shell reads it whole, whatever it holds. Git hands the program of the project to a shell. */
function quoted(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/**
 * The settings that say who hands git the secret of an address. The first one empties the list that
 * the repository may hold, so the program of the project is the only one that is asked.
 */
export function credentialSettings(remote: Remote): string[] {
  if (remote.credentials === undefined) return [];
  const program = remote.credentials.map(quoted).join(" ");
  return ["-c", "credential.helper=", "-c", `credential.helper=!${program}`];
}

/**
 * What the programs that reach a remote need of the machine: the folder of its user, where the keys
 * and the known hosts are, and the agent that holds the keys when there is one. SSH is told never
 * to ask a person: a question that nobody answers would hold the stream until the time ran out.
 */
export function reachOf(
  machine: Readonly<Record<string, string | undefined>>,
  limits: RemoteLimits = REMOTE_LIMITS,
): Record<string, string> {
  const agent = machine["SSH_AUTH_SOCK"];
  const ssh = [
    "ssh -o BatchMode=yes",
    `-o ConnectTimeout=${limits.connectSeconds}`,
    `-o ServerAliveInterval=${limits.keepAliveSeconds}`,
    `-o ServerAliveCountMax=${limits.keepAlivesUnanswered}`,
  ];
  return {
    HOME: machine["HOME"] ?? "",
    GIT_SSH_COMMAND: ssh.join(" "),
    ...(agent === undefined ? {} : { SSH_AUTH_SOCK: agent }),
  };
}

export function lowestSpeedVariables(limits: RemoteLimits = REMOTE_LIMITS): Record<string, string> {
  return {
    GIT_HTTP_LOW_SPEED_LIMIT: `${limits.lowestBytesPerSecond}`,
    GIT_HTTP_LOW_SPEED_TIME: `${limits.lowSpeedSeconds}`,
  };
}

/** Runs a git that works with the remote of a project. */
function runGitReachingRemote(
  repository: string,
  remote: Remote,
  args: readonly string[],
  limits: RemoteLimits = REMOTE_LIMITS,
): Promise<GitResult> {
  const settings = credentialSettings(remote);
  const reach = { ...reachOf(process.env, limits), ...lowestSpeedVariables(limits) };
  // unobservable: duration: a test would wait ten minutes to see the longer time
  return git(repository, [...settings, ...args], undefined, reach, REMOTE_TIMEOUT_MS);
}

/**
 * Reads the branch of the remote, and answers the commit it is at. What it read is kept in the
 * repository under a name of its own. A remote that does not answer is asked again, since a
 * network fails for a moment more often than for good.
 */
async function readBranchOfRemote(
  repository: string,
  trunk: string,
  remote: Remote,
  retries: Retries,
  limits: RemoteLimits,
): Promise<string> {
  const kept = `${READ_PREFIX}${trunk}`;
  // The plus: what is kept is what the remote holds now, also when its history was written again.
  const wanted = `+${branchRef(remote.branch)}:${kept}`;
  let said = "";
  // The first try waits for nothing. Each of the others comes after its wait.
  for (const wait of [undefined, ...retries.pausesMs]) {
    if (wait !== undefined) await retries.pause(wait);
    // The two dashes: whatever the address looks like, git takes it for an address and no option.
    const fetched = await runGitReachingRemote(
      repository,
      remote,
      ["fetch", "--no-tags", "--", remote.url, wanted],
      limits,
    );
    if (fetched.ok) return gitOutput(repository, ["rev-parse", kept]);
    said = fetched.output;
  }
  throw new Error(`The branch ${remote.branch} of the remote could not be read. Git said: ${said}`);
}

/**
 * Takes a commit to the branch of the remote. The remote takes it only when the commit grew from
 * what the branch holds, so nothing that someone else put there is ever lost.
 */
export function publish(repository: string, commit: string, remote: Remote): Promise<GitResult> {
  const where = `${commit}:${branchRef(remote.branch)}`;
  return runGitReachingRemote(repository, remote, [
    "push",
    // unobservable: fence: without it git still fails on such an address, since nothing is left to push to
    "--",
    remote.url,
    where,
  ]);
}

/**
 * Puts a commit on a branch of the remote whatever that branch holds: for a branch that is boros's
 * own there, and never for a trunk.
 */
export function replace(repository: string, commit: string, remote: Remote): Promise<GitResult> {
  const where = `+${commit}:${branchRef(remote.branch)}`;
  return runGitReachingRemote(repository, remote, [
    "push",
    // unobservable: fence: without it git still fails on such an address, since nothing is left to push to
    "--",
    remote.url,
    where,
  ]);
}

/** Takes a branch away from the remote. For a branch that is boros's own there, and never for a trunk. */
export function withdraw(repository: string, remote: Remote): Promise<GitResult> {
  return runGitReachingRemote(repository, remote, [
    "push",
    // unobservable: fence: without it git still fails on such an address, since nothing is left to push to
    "--",
    remote.url,
    `:${branchRef(remote.branch)}`,
  ]);
}

/**
 * Makes the trunk of boros what the branch of the remote holds now. The branch of the remote is the
 * trunk of the project, and the one of boros is its copy: it moves when the remote is read, and
 * when the remote took a commit of boros, and at no other time.
 *
 * A trunk that the remote left behind moves forward, and one that is not there yet is created. A
 * trunk that is ahead holds work that boros verified before it knew the remote, and that work goes
 * there. When each holds what the other does not, someone wrote the history of the remote again,
 * and nothing here can tell which of the two is right: that is an error, and nothing is moved.
 */
export async function followRemote(
  repository: string,
  trunk: string,
  remote: Remote,
  retries: Retries = REMOTE_RETRIES,
  limits: RemoteLimits = REMOTE_LIMITS,
): Promise<void> {
  const theirs = await readBranchOfRemote(repository, trunk, remote, retries, limits);
  const trunkRef = branchRef(trunk);
  const found = await git(repository, ["rev-parse", trunkRef]);
  const ours = found.ok ? found.output : "";
  if (ours === "" || (await isAncestor(repository, ours, theirs))) {
    await gitOutput(repository, ["update-ref", trunkRef, theirs]);
    return;
  }
  if (!(await isAncestor(repository, theirs, ours))) {
    throw new Error(
      `The trunk ${trunk} of boros and the branch ${remote.branch} of the remote each hold what the other does not: ${ours} here and ${theirs} there.`,
    );
  }
  const sent = await publish(repository, ours, remote);
  if (!sent.ok)
    throw new Error(`The remote did not take the trunk ${trunk} of boros. Git said: ${sent.output}`);
}
