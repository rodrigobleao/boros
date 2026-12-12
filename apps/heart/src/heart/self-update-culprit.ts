import { resolve } from "node:path";
import { BOROS_SLUG, type Card, type Project } from "@boros/shared";
import type { Heart } from "../heart";
import {
  BROKE_SELF_UPDATE,
  type BrokenRelease,
  CULPRIT_DETECTOR,
  type CulpritReport,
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
    boros: () => borosProject(heart),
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
    report: (r) => tell(heart, r),
    worktreesDir: heart.d.paths.worktrees,
    warn: (line) => heart.d.log?.warn(line),
  });
  services.set(heart, service);
  return service;
}

/**
 * One broken release told once: one incident (raised and quiet at once, so it resolves by itself after
 * `incidents.quietMinutes`), one passive notification and one item in boros's digest. Nothing asks the user to act.
 */
function tell(heart: Heart, r: CulpritReport): void {
  const now = heart.now().toISOString();
  const signal = {
    detector: CULPRIT_DETECTOR,
    key: r.key,
    project: "",
    card: r.card,
    severity: "warning" as const,
    summary: `${r.title}: ${r.body}`.replace(/\s+/g, " ").slice(0, 300),
    evidence: { events: [], facts: { title: r.title, card: r.card } },
    openedAt: now,
    seenAt: now,
  };
  try {
    heart.incidents.follow({ raised: [signal], cleared: [signal] }, []);
  } catch (e) {
    heart.d.log?.warn(`the incident of the broken release ${r.key.slice(0, 7)}: ${String(e)}`);
  }
  const slug = borosProject(heart)?.project.slug ?? BOROS_SLUG;
  void heart.notifier.emit("card.handoff", r.title, r.body.slice(0, 300), `/p/${slug}/board`).catch(() => {});
  heart.digest.recordNote(slug, { ref: `${CULPRIT_DETECTOR}:${r.key}`, title: r.title, detail: r.body });
}

/**
 * boros's own project and the repository its cards merge into: the project `boros`, with the repository the heart
 * runs from when it is one of them, otherwise its first. Null when this heart has no such project.
 */
export function borosProject(heart: Heart): { project: Project; repo: Project["repos"][number] } | null {
  const project = heart.projects.list().find((p) => p.slug === BOROS_SLUG);
  const root = resolve(heart.d.paths.repo);
  const repo = project?.repos.find((r) => resolve(r.path) === root) ?? project?.repos[0];
  return project && repo ? { project, repo } : null;
}

function latest(heart: Heart, project: Project, card: Card): Card {
  return heart.cachedCard(project.slug, card.id) ?? card;
}

/**
 * The rolled-back heart hands its broken release to the culprit service. True when the service tells the user (one
 * incident once it is handled); false when this heart has no boros project to look in, and the caller tells it.
 */
export function afterRollback(heart: Heart, release: BrokenRelease): boolean {
  if (!borosProject(heart)) return false;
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
  if (!borosProject(heart)) return false;
  culprits(heart).take({ kind: "load_check", ...refusal });
  return true;
}
