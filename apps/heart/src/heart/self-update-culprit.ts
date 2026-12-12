import type { Card, Project } from "@boros/shared";
import type { Heart } from "../heart";
import {
  BROKE_SELF_UPDATE,
  type BrokenRelease,
  CULPRIT_DETECTOR,
  CulpritService,
  jobKey,
  MAX_BROKEN_RELEASES,
} from "../update/culprit";
import type { Refusal } from "../update/updater";

/**
 * The heart's side of the self-update safety net (HEART-96, ADR 0082): broken releases reach the culprit service from
 * the rolled-back boot (afterBoot) and from the updater, which hands it a release it refuses for good because it did
 * not install, load or build (`Updater.handRefusals`). Its jobs are kept in the kv table and resumed at start.
 */

const services = new WeakMap<Heart, CulpritService>();
const watched = new WeakSet<Heart>();

/** The heart's culprit service, built once. */
export function culprits(heart: Heart): CulpritService {
  const known = services.get(heart);
  if (known) return known;
  const service = new CulpritService({
    kvGet: (key) => heart.d.db.kvGet(key),
    kvSet: (key, value) => heart.d.db.kvSet(key, value),
    boros: () => heart.borosRepo(),
    cards: (project) => heart.cards(project),
    backend: heart.backend,
    waitForChecks: (project, card, branch) => heart.runner.waitForChecks(project, card, branch),
    mergeLock: (fn) => heart.mergeLock(fn),
    setCardStatus: (project, card, status) =>
      heart.setCardStatus(project, latest(heart, project, card), status),
    recordStop: (project, card, why, rerun) => {
      heart.recovery.record(
        project.slug,
        card.id,
        BROKE_SELF_UPDATE,
        why,
        rerun
          ? { kind: "retry", attempt: 1, of: 1, dueAt: heart.now().toISOString() }
          : { kind: "digest", why: `it broke ${MAX_BROKEN_RELEASES} releases` },
      );
      // Its run again comes from the culprit service once the revert merged, from scratch: never a due retry, which
      // would continue on the reverted branch.
      if (rerun) heart.recovery.clearPending(project.slug, card.id, "runs again once its revert merges");
    },
    rerun: async (project, card, brief) => {
      await heart.runner.prepareRetry(project, latest(heart, project, card), brief, "scratch");
      const now = latest(heart, project, card);
      if (now.status === "blocked") await heart.setCardStatus(project, now, "ready");
    },
    report: (r) => {
      const reported = heart.incidents.report({
        detector: CULPRIT_DETECTOR,
        key: r.key,
        project: "",
        card: r.card,
        severity: "warning",
        summary: `${r.title}: ${r.body}`.replace(/\s+/g, " ").slice(0, 300),
        evidence: { events: [], facts: { title: r.title, body: r.body.slice(0, 300), card: r.card } },
      });
      if (reported.change) heart.followIncident(reported.change);
    },
    worktreesDir: heart.d.paths.worktrees,
    warn: (line) => heart.d.log?.warn(line),
  });
  services.set(heart, service);
  return service;
}

function latest(heart: Heart, project: Project, card: Card): Card {
  return heart.cachedCard(project.slug, card.id) ?? card;
}

/**
 * The rolled-back heart hands its broken release to the culprit service. True when the service tells the user (one
 * incident once it is handled); false when this heart has no boros project to look in, and the caller tells it.
 */
export function afterRollback(heart: Heart, release: BrokenRelease): boolean {
  if (!heart.borosRepo()) return false;
  culprits(heart).take(release);
  return true;
}

/** At start: jobs a restart cut short continue, and the updater hands its refused releases to the culprit service. */
export function watchCulprits(heart: Heart): void {
  if (watched.has(heart)) return;
  watched.add(heart);
  const service = culprits(heart);
  const stored = heart.d.db.all<{ key: string; value: string }>(
    "SELECT key, value FROM kv WHERE key LIKE ?",
    `${jobKey("")}%`,
  );
  for (const to of service.pending(stored))
    heart.inBackground(service.resume(to), `the broken release ${to.slice(0, 7)}`);
  heart.updater.handRefusals((refusal) => takeRefusal(heart, refusal));
}

/**
 * A release the updater refused for good because it did not install, load or build. True when the culprit service
 * took it (it tells the user, in one incident); false when this heart has no boros project, and the updater does.
 */
export function takeRefusal(heart: Heart, refusal: Refusal): boolean {
  if (!heart.borosRepo()) return false;
  culprits(heart).take({ kind: "load_check", ...refusal });
  return true;
}
