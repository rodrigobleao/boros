import type { Card, Project } from "@boros/shared";
import { Git } from "../git";
import type { Heart } from "../heart";
import {
  BROKE_SELF_UPDATE,
  type BrokenRelease,
  CULPRIT_DETECTOR,
  CulpritService,
  jobKey,
  MAX_BROKEN_RELEASES,
} from "../update/culprit";

/**
 * The heart's side of the self-update safety net (HEART-96, ADR 0082): broken releases reach the culprit service from
 * the rolled-back boot (afterBoot) and from a release refused for good because it did not load (the updater's
 * `update.blocked`, looked at every minute). Its jobs are kept in the kv table and resumed at start.
 */

/** kv key of the last `update.blocked` value looked at: a refused release is taken once. */
export const SEEN_BLOCKED = "self-update.culprit.seen";
/** The updater's kv key of the release it will not try again (a rollback or a refusal). */
const UPDATE_BLOCKED = "update.blocked";
/** The title of the updater's notification when a release cannot update the heart. */
const REFUSED_TITLE = "boros did not update itself";
/** How often the refused-release check runs. */
const CHECK_EVERY_MS = 60_000;

const services = new WeakMap<Heart, CulpritService>();
const timers = new WeakMap<Heart, NodeJS.Timeout>();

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

/** At start: jobs a restart cut short continue, and the refused-release check runs every minute. */
export function watchCulprits(heart: Heart): void {
  if (timers.has(heart)) return;
  const service = culprits(heart);
  const stored = heart.d.db.all<{ key: string; value: string }>(
    "SELECT key, value FROM kv WHERE key LIKE ?",
    `${jobKey("")}%`,
  );
  for (const to of service.pending(stored))
    heart.inBackground(service.resume(to), `the broken release ${to.slice(0, 7)}`);
  // What was refused before this check existed is not taken now.
  if (heart.d.db.kvGet(SEEN_BLOCKED) === null)
    heart.d.db.kvSet(SEEN_BLOCKED, heart.d.db.kvGet(UPDATE_BLOCKED) ?? "");
  const timer = setInterval(() => {
    heart.inBackground(checkRefused(heart), "the refused-release check");
  }, CHECK_EVERY_MS);
  timer.unref?.();
  timers.set(heart, timer);
}

export function unwatchCulprits(heart: Heart): void {
  const timer = timers.get(heart);
  if (timer) clearInterval(timer);
  timers.delete(heart);
}

/**
 * A release the updater refused for good because it did not install, load or build (`update.blocked` moved without a
 * rollback): the culprit service takes it, with the updater's last refusal as its log.
 */
export async function checkRefused(heart: Heart): Promise<void> {
  const blocked = heart.d.db.kvGet(UPDATE_BLOCKED) ?? "";
  if (blocked === "" || blocked === heart.d.db.kvGet(SEEN_BLOCKED)) return;
  heart.d.db.kvSet(SEEN_BLOCKED, blocked);
  const service = culprits(heart);
  if (service.known(blocked) || !heart.borosRepo()) return;
  const git = new Git(heart.d.paths.repo);
  const from = await git.tryRun("rev-parse", "HEAD");
  if (!from.ok) return;
  const tag = await git.tryRun("describe", "--tags", "--exact-match", blocked);
  const refusal = lastRefusal(heart);
  service.take({
    kind: "load_check",
    from: from.out,
    to: blocked,
    name: tag.ok && tag.out !== "" ? tag.out : blocked.slice(0, 7),
    step: (refusal.split(". boros keeps running")[0] ?? refusal).slice(0, 300),
    log: refusal,
  });
}

/** The text of the updater's last refusal, kept by its incident (HEART-158). */
function lastRefusal(heart: Heart): string {
  const row = heart.d.db.get<{ evidence: string }>(
    "SELECT evidence FROM incidents WHERE summary LIKE ? ORDER BY last_seen_at DESC, id DESC LIMIT 1",
    `${REFUSED_TITLE}:%`,
  );
  try {
    const facts: unknown = row ? Reflect.get(JSON.parse(row.evidence), "facts") : null;
    const body = typeof facts === "object" && facts !== null ? Reflect.get(facts, "body") : null;
    return typeof body === "string" ? body : "the updater left no output";
  } catch {
    return "the updater left no output";
  }
}
