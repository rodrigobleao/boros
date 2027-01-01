import { setTimeout as sleep } from "node:timers/promises";
import { type ProjectConfig, subjectOfMomentaryTroubles, type Troubles } from "@boros/application";
import { MS_PER_MINUTE } from "@boros/kernel";
import { isAncestor } from "../candidate/checkout.ts";
import {
  allowProtocolAlone,
  askGitAndRefuseCutAnswer,
  branchRef,
  type GitResult,
  git,
  gitOutput,
} from "../shared/git.ts";
import type { Retries } from "./rebase.ts";
import { makeErrorOfFailedRemoteCall } from "./silence-of-remote.ts";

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

// why: outside the branches, so that no stream and no command about branches takes the mark for one; held by "keeps what it read under a name of its own, which is no branch"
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

const PROTOCOLS_NAMED_BY_A_SCHEME = ["https", "http", "ssh", "file"];
const NO_PROTOCOL = "";

const ADDRESS_NAMING_A_HELPER = /^[A-Za-z0-9][A-Za-z0-9+.-]*::/;
const ADDRESS_WITH_A_SCHEME = /^([A-Za-z0-9][A-Za-z0-9+.-]*):\/\//;
const ADDRESS_OF_HOST_AND_PATH = /^[^-/:][^/:]*:/;

export function protocolOfAddress(address: string): string {
  if (ADDRESS_NAMING_A_HELPER.test(address)) return NO_PROTOCOL;
  const scheme = ADDRESS_WITH_A_SCHEME.exec(address)?.[1];
  if (scheme !== undefined)
    return PROTOCOLS_NAMED_BY_A_SCHEME.find((known) => known === scheme) ?? NO_PROTOCOL;
  return ADDRESS_OF_HOST_AND_PATH.test(address) ? "ssh" : "file";
}

// why: a git with no language set may still take the one of the machine, and boros reads its words in English; held by "is asked in English, whatever the language of the machine"
const ENGLISH_MESSAGES = { LC_MESSAGES: "C" };

/** Runs a git that works with the remote of a project. */
function runGitReachingRemote(
  repository: string,
  remote: Remote,
  args: readonly string[],
  limits: RemoteLimits = REMOTE_LIMITS,
): Promise<GitResult> {
  const settings = credentialSettings(remote);
  const reach = {
    ...reachOf(process.env, limits),
    ...lowestSpeedVariables(limits),
    ...allowProtocolAlone(protocolOfAddress(remote.url)),
    ...ENGLISH_MESSAGES,
  };
  // unobservable: duration: a test would wait ten minutes to see the longer time
  return git(repository, [...settings, ...args], undefined, reach, REMOTE_TIMEOUT_MS);
}

// why: a network fails for a moment more often than for good, so a remote that does not answer is asked again; held by "is read at the try when it answers again, and no more is asked"
async function readBranchOfRemote(
  repository: string,
  remote: Remote,
  retries: Retries,
  limits: RemoteLimits,
): Promise<string> {
  // why: a fetch that wrote the mark would lose how far the remote was known to be before the two are compared; held by "keeps the mark until the trunk is back, so the next read follows it back and sends nothing"
  const kept = "FETCH_HEAD";
  const wanted = branchRef(remote.branch);
  // why: git takes an address that starts with a dash for an option; held by "takes an address that looks like an option for an address, when it reads and when it writes"
  const args = ["fetch", "--no-tags", "--", remote.url, wanted];
  const fetchBranch = () => runGitReachingRemote(repository, remote, args, limits);
  let fetched = await fetchBranch();
  for (const wait of retries.pausesMs) {
    if (fetched.ok) break;
    await retries.pause(wait);
    fetched = await fetchBranch();
  }
  if (fetched.ok) return gitOutput(repository, ["rev-parse", kept]);
  throw makeErrorOfFailedRemoteCall(`The branch ${remote.branch} of the remote could not be read.`, fetched);
}

type RemoteTroubles = { readonly troubles: Troubles | undefined; readonly project: string };

export type RemoteReading = { readonly retries: Retries; readonly troubles: Troubles | undefined };

export function markRemoteBranchAt(repository: string, trunk: string, commit: string): Promise<string> {
  return gitOutput(repository, ["update-ref", `${READ_PREFIX}${trunk}`, commit]);
}

type MovedBack = {
  readonly trunk: string;
  readonly branch: string;
  readonly was: string;
  readonly theirs: string;
};

async function followRemoteBack(repository: string, back: MovedBack, told?: RemoteTroubles): Promise<void> {
  const { trunk, branch, was, theirs } = back;
  await gitOutput(repository, ["update-ref", branchRef(trunk), theirs]);
  if (told?.troubles) {
    const subject = subjectOfMomentaryTroubles(`the remote of the project ${told.project}`);
    told.troubles.tell(subject, [
      `The branch ${branch} of the remote was moved back, behind where boros knew it to be: the trunk ${trunk} of boros was at ${was} and follows it to ${theirs} now, and sends nothing there.`,
    ]);
  }
  await markRemoteBranchAt(repository, trunk, theirs);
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

export function listBranchOfRemote(repository: string, remote: Remote): Promise<GitResult> {
  const wanted = branchRef(remote.branch);
  return runGitReachingRemote(repository, remote, ["ls-remote", "--", remote.url, wanted]);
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
 */
export async function followRemote(
  repository: string,
  trunk: string,
  remote: Remote,
  retries: Retries = REMOTE_RETRIES,
  limits: RemoteLimits = REMOTE_LIMITS,
  told?: RemoteTroubles,
): Promise<void> {
  const ahead = await bringTrunkFromRemote(repository, trunk, remote, retries, limits, told);
  if (ahead === undefined) return;
  const sent = await publish(repository, ahead, remote);
  if (!sent.ok)
    throw makeErrorOfFailedRemoteCall(`The remote did not take the trunk ${trunk} of boros.`, sent);
  await markRemoteBranchAt(repository, trunk, ahead);
}

async function bringTrunkFromRemote(
  repository: string,
  trunk: string,
  remote: Remote,
  retries: Retries,
  limits: RemoteLimits,
  told: RemoteTroubles | undefined,
): Promise<string | undefined> {
  const theirs = await readBranchOfRemote(repository, remote, retries, limits);
  const trunkRef = branchRef(trunk);
  const found = await askGitAndRefuseCutAnswer(repository, ["rev-parse", trunkRef]);
  const ours = found.ok ? found.output : "";
  const known = await gitOutput(repository, [
    "for-each-ref",
    "--format=%(objectname)",
    `${READ_PREFIX}${trunk}`,
  ]);
  if (known !== theirs && (await isAncestor(repository, theirs, known))) {
    const was = ours === theirs ? known : ours;
    await followRemoteBack(repository, { trunk, branch: remote.branch, was, theirs }, told);
    return undefined;
  }
  await markRemoteBranchAt(repository, trunk, theirs);
  if (ours === "" || (await isAncestor(repository, ours, theirs))) {
    await gitOutput(repository, ["update-ref", trunkRef, theirs]);
    return undefined;
  }
  if (!(await isAncestor(repository, theirs, ours))) {
    throw new Error(
      `The trunk ${trunk} of boros and the branch ${remote.branch} of the remote each hold what the other does not: ${ours} here and ${theirs} there.`,
    );
  }
  return ours;
}

export function followRemoteOfProject(
  project: ProjectConfig,
  remote: Remote,
  reading: RemoteReading,
): Promise<void> {
  const told = { troubles: reading.troubles, project: project.id };
  return followRemote(project.repository, project.trunk, remote, reading.retries, REMOTE_LIMITS, told);
}

export async function readRemoteAndSendNothing(
  project: ProjectConfig,
  remote: Remote,
  reading: RemoteReading,
): Promise<void> {
  const told = { troubles: reading.troubles, project: project.id };
  const { repository, trunk } = project;
  await bringTrunkFromRemote(repository, trunk, remote, reading.retries, REMOTE_LIMITS, told);
}
