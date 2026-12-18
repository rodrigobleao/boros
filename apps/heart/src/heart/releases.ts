import { resolve } from "node:path";
import { BOROS_SLUG } from "@boros/shared";
import { RELEASE_REF } from "../digest/digest";
import type { Heart } from "../heart";
import type { ReleaseEvent } from "../release/release";
import { parseTag } from "../release/version";
import { takeHeld } from "../update/rollback";

/** boros's own releases as the heart sees them (HEART-110): what it runs, the major command, the digest. */
export class HeartReleases {
  /** The release tag this heart booted on, or null when it does not run from the release checkout. */
  async runningRelease(this: Heart): Promise<string | null> {
    if (resolve(this.d.paths.repo) !== resolve(this.d.paths.release)) return null;
    const tag = `v${(await this.build).version}`;
    return parseTag(tag) ? tag : null;
  }

  /** A promotion (undoable) or a major release goes in boros's digest. */
  recordRelease(this: Heart, event: ReleaseEvent): void {
    this.digest.recordRelease(BOROS_SLUG, {
      tag: event.tag,
      title:
        event.kind === "promoted"
          ? `${event.from} promoted to stable ${event.tag}`
          : `Major release ${event.tag} released`,
      detail: event.detail,
      undoable: event.kind === "promoted",
    });
    this.hub.publish({ type: "digest.updated", project: BOROS_SLUG }, BOROS_SLUG);
  }

  /**
   * The user's command (`boros release major` or the button in Settings, with Face ID): the next release is the next
   * major. Recorded in the digest; resolves with what the user is told.
   */
  async requestMajorRelease(this: Heart): Promise<string> {
    if (!this.releases) throw new Error("boros cuts no release here: no GitHub access is configured");
    const tag = await this.releases.requestMajor();
    this.digest.recordRelease(BOROS_SLUG, {
      tag: `${tag}-requested`,
      title: `Major release ${tag} requested`,
      detail: `You asked for the major release ${tag}: boros releases it once main is green.`,
      undoable: false,
    });
    this.hub.publish({ type: "digest.updated", project: BOROS_SLUG }, BOROS_SLUG);
    return `boros releases ${tag} once main is green; the digest records it.`;
  }

  /**
   * Update now (the button next to the "update batched" line, `boros release now`; boros#1390): the batched patch
   * release goes out early through the same path as a closed batch window, so main's CI, the release pull request's CI
   * and the updater's drain still run. A second request starts nothing more. `batch` names the batch the button was
   * shown (`FeastUpdate.release.batch`): when another is batched now, nothing starts. Resolves with what the user is told.
   */
  releaseNow(this: Heart, batch?: string): string {
    if (!this.releases) throw new Error("boros cuts no release here: no GitHub access is configured");
    const outcome = this.releases.releaseNow(batch);
    if (outcome === "nothing")
      return "Nothing is batched: no patch release waits for its batch window, so nothing starts.";
    if (outcome === "changed")
      return "This batch already went out or changed: boros left the batch now waiting as it is; look at the update line and ask again.";
    if (outcome === "already")
      return "The batched update is already going out: boros opens no other release.";
    // The next tick starts it, past the kill switch and the offline check like any due release; the board shows
    // "updating…" at once.
    this.hub.publish({ type: "feast.updated", feast: this.feastSnapshot() });
    return "boros releases the batched update now: once main's CI is green its release pull request merges after green CI, and the update applies after the safe drain.";
  }

  /** Undo a promotion from the digest: `ref` is the digest item's `release:<tag>`. */
  async undoRelease(this: Heart, ref: string): Promise<string> {
    if (!this.releases) throw new Error("boros cuts no release here: no GitHub access is configured");
    return this.releases.demote(ref.slice(RELEASE_REF.length));
  }

  /**
   * What the boot left to say about releases: a rollback the deploy guard could not make (no release the database
   * allows), and the database backups made before breaking migrations.
   */
  releaseNotices(this: Heart): void {
    const held = takeHeld(this.d.paths.home);
    if (held)
      this.notify(
        "heart.problem",
        `boros stays on ${held.tag}, which does not stay up`,
        `${held.tag} failed its boots, but ${held.why}. Start a rescue to fix it.`,
      );
    // Information, like the notice of a self-update: the migration went through.
    for (const backup of this.d.db.backups)
      this.notify(
        "card.handoff",
        "boros backed up its database before a breaking migration",
        `The backup is ${backup}. To restore it, stop the heart and copy it over state.db (docs/operations/releases-and-rollback.md).`,
      );
  }
}
