import { existsSync } from "node:fs";
import { join } from "node:path";
import type { HeartRuns } from "@boros/shared";
import { Git } from "../git";
import { parseTag } from "../release/version";
import { resolveHome } from "../volume/home";
import { blockedReleases, headTag, localTags, newestRelease } from "./release-checkout";

export interface ReleaseStatusDeps {
  /** The release checkout (`~/.boros/release`). */
  release: string;
  /** The state folder (blocked releases). */
  home: string;
  /** The development checkout, read for tags while there is no release checkout. */
  repo: string;
  /** The release tags on origin; null when it cannot be reached (then the checkout's own tags count). */
  remoteTags?: (dir: string) => Promise<string[] | null>;
  /** What the running heart says it runs; rejects when it does not answer. */
  heart: () => Promise<HeartRuns>;
}

/** How long origin has to list its tags before `boros status` goes on with the checkout's own. */
export const LS_REMOTE_TIMEOUT_MS = 15_000;

/**
 * origin's `vX.Y.Z` tags, read without changing the checkout; null when origin does not answer in time. Past
 * `timeoutMs` git is killed with ssh and everything else it started (FIX-223).
 */
export async function lsRemoteTags(dir: string, timeoutMs = LS_REMOTE_TIMEOUT_MS): Promise<string[] | null> {
  const r = await new Git(dir, { remoteTimeoutMs: timeoutMs }).tryRun(
    "ls-remote",
    "--tags",
    "--refs",
    "origin",
  );
  if (!r.ok) return null;
  return r.out
    .split("\n")
    .map((line) => line.split("refs/tags/")[1]?.trim() ?? "")
    .filter((t) => parseTag(t) !== null);
}

/**
 * The line `boros status` prints about releases (ADR 0042): what the running heart says it runs, from which
 * checkout, the newest release available (never one that was refused or rolled back) and the refused one. When the
 * heart does not answer, what the checkouts suggest, said to be a guess.
 */
export async function releaseStatus(d: ReleaseStatusDeps): Promise<string> {
  const hasRelease = existsSync(join(d.release, ".git"));
  const dir = hasRelease ? d.release : d.repo;
  const git = new Git(dir);
  const remote = await (d.remoteTags ?? lsRemoteTags)(dir);
  const tags = [...new Set([...(remote ?? []), ...(await localTags(git))])];
  const blocked = blockedReleases(d.home);
  const newest = newestRelease(tags, blocked);
  const available = newest ? `newest release ${newest}` : "no release yet";
  const refusedTag = newestRelease(blocked, []);
  const about = (running: string | null) => {
    const current = running !== null && running === newest ? "up to date" : available;
    return refusedTag ? `${current}; release ${refusedTag} was refused` : current;
  };

  let runs: HeartRuns;
  try {
    runs = await d.heart();
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    const guess = `Release: the heart did not answer (${why}), so this is a guess: it runs`;
    if (!hasRelease) return `${guess} main from ${d.repo} (${about(null)}).`;
    const head = (await headTag(git)) ?? `untagged ${(await git.head()).slice(0, 7)}`;
    return `${guess} ${head} from ${d.release} (${about(head)}).`;
  }

  const { version, commit } = runs.heart;
  const tag = parseTag(`v${version}`) ? `v${version}` : null;
  const at = commit ? ` at ${commit.slice(0, 7)}` : "";
  if (runs.checkout === null) return `Release: the heart runs ${tag ?? `${version}${at}`} (${about(tag)}).`;
  if (resolveHome(runs.checkout) === resolveHome(d.release))
    return `Release: the heart runs ${tag ?? `untagged${at}`} from the release checkout ${d.release} (${about(tag)}).`;
  return `Release: the heart runs main${at} from the development checkout ${runs.checkout} (${about(null)}).`;
}
