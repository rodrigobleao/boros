import { BOROS_SLUG, type Card, type Incident, type OpenSignal, withCardPriority } from "@boros/shared";
import type { Heart } from "../heart";
import { githubIncidentIssues, IncidentFollowUp, type IncidentIssues } from "../incidents";
import { effectiveRisk } from "../scheduler/risk";
import type { ReleaseLag } from "../update/updater";
import { borosProject } from "./self-update-culprit";

/** How long the heart may run an older release than the newest, outside a drain, before boros alarms (HEART-159). */
export const RELEASE_LAG_MS = 60 * 60_000;
/** The incidents' detector name: one incident per newest tag the heart lags behind. */
export const RELEASE_LAG_DETECTOR = "release-lag";
/** The notification of the alarm: the user is asked to look (Needs you). */
export const RELEASE_LAG_EVENT = "version.ready_to_shed";
/** The newest tag boros already alarmed about, so a restart or the next check never alarms twice. */
const ALERTED_KEY = "update.releaseLagAlerted";
/** The newest tag whose incident is open, so it is cleared once the heart runs it (or newer). */
const OPEN_KEY = "update.releaseLagOpen";

/** Where each heart's release-lag incidents keep their issue (HEART-158's service); tests replace it. */
const issueSources = new WeakMap<Heart, () => IncidentIssues | null>();
const followUps = new WeakMap<Heart, IncidentFollowUp>();
/** The FIX card being filed per heart, so two checks never file it twice. */
const filing = new WeakMap<Heart, Promise<void>>();

/** Make the heart's release-lag incidents keep their issues in `issues` (tests: MemoryIncidentIssues). */
export function useLagIssues(heart: Heart, issues: () => IncidentIssues | null): void {
  issueSources.set(heart, issues);
  followUps.delete(heart);
}

/** The incident-issue service of a heart: one issue per incident on boros's own repository, on GitHub by default. */
function followUpOf(heart: Heart): IncidentFollowUp {
  const known = followUps.get(heart);
  if (known) return known;
  const github = heart.d.github;
  const fallback = github ? githubIncidentIssues(github) : null;
  const followUp = new IncidentFollowUp({
    db: heart.d.db,
    now: () => heart.now(),
    issues: () => issueSources.get(heart)?.() ?? fallback,
    repoOf: (project) => (project === BOROS_SLUG ? (borosProject(heart)?.repo.github ?? null) : null),
    warn: (line) => heart.d.log?.warn(line),
  });
  followUps.set(heart, followUp);
  return followUp;
}

/**
 * Whether `lag` is due an alarm: the heart has run an older release than the newest for more than an hour, no drain
 * is under way (a drain is the move itself), and boros has not alarmed about that tag yet.
 */
export function lagAlarmDue(
  lag: ReleaseLag | null,
  o: { now: number; draining: boolean; alerted: string | null },
): boolean {
  if (!lag || o.draining) return false;
  if (o.alerted === lag.newest) return false;
  return o.now - lag.since > RELEASE_LAG_MS;
}

/** The signal of the incident for a heart lagging behind `lag.newest`. */
export function lagSignal(lag: ReleaseLag, at: string): OpenSignal {
  const running = lag.running ?? "a checkout on no tag";
  const minutes = Math.round((Date.parse(at) - lag.since) / 60_000);
  return {
    detector: RELEASE_LAG_DETECTOR,
    key: lag.newest,
    project: BOROS_SLUG,
    card: null,
    severity: "critical",
    summary: `The heart still runs ${running}, ${minutes} min after release ${lag.newest} came out, and no update is under way.`,
    evidence: {
      events: [],
      facts: {
        title: `The heart is behind release ${lag.newest}`,
        running: lag.running,
        newest: lag.newest,
        since: new Date(lag.since).toISOString(),
      },
    },
    openedAt: at,
    seenAt: at,
  };
}

/** The milestone of a release tag (`v0.4.2` → `v0.4`); the tag itself when it is not MAJOR.STABLE.DAILY. */
function milestoneOf(tag: string): string {
  return /^(v\d+\.\d+)\.\d+$/.exec(tag)?.[1] ?? tag;
}

/** The FIX card of a heart left behind `incident`'s tag, without its id. */
export function lagFixDraft(incident: Incident, repo: string): Omit<Card, "id" | "createdAt"> {
  const newest = incident.key;
  const running = String(incident.evidence.facts.running ?? "an older release");
  const draft: Omit<Card, "id" | "createdAt"> = {
    title: `The heart still runs ${running} after release ${newest} came out`,
    project: BOROS_SLUG,
    repo,
    type: "fix",
    risk: "high",
    status: "ready",
    version: milestoneOf(newest),
    skills: ["systematic-debugging"],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: ["apps/heart/src/update/**", "apps/heart/src/heart/update-drain.ts"],
    tokenBudget: 300_000,
    acceptance: [
      `The cause that kept the heart on ${running} for more than an hour after ${newest} came out, with no drain under way, is found and fixed (a test reproduces it).`,
      `The heart moves to ${newest} (or a newer release) by itself once the fix is released.`,
      "The project's checks pass.",
    ],
    description: `${incident.summary} This card is the incident's own issue (incident ${incident.id}).`,
    references: [],
    priorityCritical: false,
  };
  return withCardPriority(draft, "high");
}

/**
 * File the incident's FIX card on its own issue through HEART-158's service (no second issue), once. Without boros's
 * own project the heart has nowhere to file it, and only the incident and the alert remain.
 */
function fileFix(heart: Heart, incident: Incident): void {
  const followUp = followUpOf(heart);
  if (followUp.cardOf(incident.id) || filing.has(heart)) return;
  const boros = borosProject(heart);
  if (!boros) return;
  const run = (async () => {
    const { project, repo } = boros;
    const listed = await heart.backend.listCards(project);
    const [id = ""] = heart.cardIds.assign(
      project.slug,
      listed.map((c) => c.id),
      ["FIX-?"],
    );
    const draft = { ...lagFixDraft(incident, repo.name), id, createdAt: heart.now().toISOString() };
    const card: Card = { ...draft, risk: effectiveRisk(draft, project.slug, heart.d.settings.get()) };
    await followUp.fixCard(incident, card, {
      create: (c) => heart.backend.createCard(project, c),
      update: (c) => heart.backend.updateCard(project, c),
    });
  })().finally(() => filing.delete(heart));
  filing.set(heart, run);
  heart.inBackground(run, `the FIX card of the release lag behind ${incident.key}`);
}

/**
 * One check of the release lag (run from the heart's lag timer): the first time the heart has lagged behind a tag for
 * more than an hour outside a drain, one incident is opened for that tag, with its one issue that becomes the FIX
 * card, and the user is alerted once in Needs you; once the heart runs that tag or a newer one, the incident's quiet
 * time starts. A FIX card a restart cut short is filed at the next check. Never throws.
 */
export async function checkReleaseLag(heart: Heart): Promise<void> {
  try {
    const lag = await heart.updater.releaseLag();
    const db = heart.d.db;
    const open = db.kvGet(OPEN_KEY) || null;
    const at = heart.now();
    if (open && lag?.newest !== open) {
      // The heart moved on (or a newer tag replaced the one it lagged behind): that incident goes quiet.
      const signal = lagSignal({ running: null, newest: open, since: at.getTime() }, at.toISOString());
      heart.incidents.follow({ raised: [], cleared: [signal] }, []);
      db.kvSet(OPEN_KEY, "");
    } else if (open) {
      const incident = openIncident(heart, open);
      if (incident) fileFix(heart, incident);
    }
    const alerted = db.kvGet(ALERTED_KEY) || null;
    if (!lag || !lagAlarmDue(lag, { now: at.getTime(), draining: heart.updater.holding(), alerted })) return;
    db.kvSet(ALERTED_KEY, lag.newest);
    const signal = lagSignal(lag, at.toISOString());
    const changes = heart.incidents.follow({ raised: [signal], cleared: [] }, []);
    db.kvSet(OPEN_KEY, lag.newest);
    const followUp = followUpOf(heart);
    for (const change of changes)
      if (change.incident.detector === RELEASE_LAG_DETECTOR)
        heart.inBackground(followUp.changed(change), `the issue of the release lag behind ${lag.newest}`);
    const incident = openIncident(heart, lag.newest);
    if (incident) fileFix(heart, incident);
    void heart.notifier
      .emit(
        RELEASE_LAG_EVENT,
        `boros is behind release ${lag.newest}`,
        signal.summary,
        `/p/${BOROS_SLUG}/board`,
      )
      .catch(() => {});
  } catch (e) {
    heart.problem(e, "the release lag check");
  }
}

function openIncident(heart: Heart, tag: string): Incident | undefined {
  return heart.incidents.open().find((i) => i.detector === RELEASE_LAG_DETECTOR && i.key === tag);
}
