import { existsSync } from "node:fs";
import { join } from "node:path";
import { execa } from "execa";
import { Git } from "../git";
import { parseTag } from "../release/version";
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
}

/** origin's `vX.Y.Z` tags, read without changing the checkout; null when origin does not answer in time. */
export async function lsRemoteTags(dir: string): Promise<string[] | null> {
  const r = await execa("git", ["ls-remote", "--tags", "--refs", "origin"], {
    cwd: dir,
    reject: false,
    timeout: 15_000,
    env: { GIT_TERMINAL_PROMPT: "0" },
  });
  if (r.exitCode !== 0) return null;
  return String(r.stdout)
    .split("\n")
    .map((line) => line.split("refs/tags/")[1]?.trim() ?? "")
    .filter((t) => parseTag(t) !== null);
}

/**
 * The line `boros status` prints about releases (ADR 0042): the tag the heart's release checkout is on and the
 * newest release available (never one that was refused or rolled back).
 */
export async function releaseStatus(d: ReleaseStatusDeps): Promise<string> {
  const onRelease = existsSync(join(d.release, ".git"));
  const dir = onRelease ? d.release : d.repo;
  const git = new Git(dir);
  const remote = await (d.remoteTags ?? lsRemoteTags)(dir);
  const tags = [...new Set([...(remote ?? []), ...(await localTags(git))])];
  const newest = newestRelease(tags, blockedReleases(d.home));
  const available = newest ? `newest release ${newest}` : "no release yet";
  if (!onRelease) return `Release: the heart runs main from ${d.repo} (${available}).`;
  const running = (await headTag(git)) ?? `untagged ${(await git.head()).slice(0, 7)}`;
  const current = newest === running ? "up to date" : available;
  return `Release: the heart runs ${running} from ${d.release} (${current}).`;
}
