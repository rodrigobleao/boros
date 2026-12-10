import { Git } from "../git";
import {
  blockedReleases,
  fetchTags,
  localTags,
  newestRelease,
  prepareRelease,
  withReleaseLock,
} from "./release-checkout";
import { type LaunchdService, switchService } from "./service";
import { pnpmInstall, smokeTest, uiBuilder } from "./updater";

type Step = (repoDir: string) => Promise<{ ok: boolean; output: string }>;

export interface AdoptDeps {
  /** The checkout `boros install` runs from: the source of the clone and of the tags. */
  repo: string;
  /** The release checkout (`~/.boros/release`). */
  release: string;
  /** The state folder. */
  home: string;
  /** The heart's launchd agent, pointed at the release checkout; null where there is none. */
  service: LaunchdService | null;
  /** Restarts the agent from its rewritten plist. */
  relaunch: (service: LaunchdService) => Promise<void>;
  /** Tests replace the slow steps. */
  install?: Step;
  smoke?: Step;
  build?: Step;
}

export type Adopted =
  | { status: "adopted"; tag: string }
  | { status: "no-release" }
  | { status: "failed"; why: string };

/**
 * Makes the release checkout run the newest release (ADR 0042): clones it, checks out the newest `vX.Y.Z` tag that
 * was never refused, installs its dependencies, proves it loads, builds the UI, then points the heart's agent at it
 * and restarts it. Without a release tag yet, nothing changes and the heart keeps running from `repo`.
 */
export async function adoptRelease(d: AdoptDeps): Promise<Adopted> {
  const git = new Git(d.repo);
  await fetchTags(git);
  const tag = newestRelease(await localTags(git), blockedReleases(d.home));
  if (!tag) return { status: "no-release" };
  const outcome = await withReleaseLock(d.home, async (): Promise<Adopted> => {
    const prepared = await prepareRelease({ source: d.repo, dir: d.release, tag });
    if (!prepared.ok) return { status: "failed", why: prepared.why };
    const steps: Array<[string, Step]> = [
      ["pnpm install", d.install ?? pnpmInstall],
      ["the smoke test", d.smoke ?? smokeTest],
      ["the UI build", d.build ?? uiBuilder(d.home)],
    ];
    for (const [name, step] of steps) {
      const r = await step(d.release);
      if (!r.ok) return { status: "failed", why: `${name} failed for ${tag}: ${r.output.slice(-300)}` };
    }
    return { status: "adopted", tag };
  });
  if (!outcome)
    return { status: "failed", why: `${d.release} is being prepared by the heart: run this again later` };
  if (outcome.status !== "adopted" || !d.service) return outcome;
  const switched = switchService(d.service, { from: d.repo, to: d.release, home: d.home });
  if (!switched.ok) return { status: "failed", why: switched.why };
  await d.relaunch(d.service);
  return outcome;
}
