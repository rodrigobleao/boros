import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BOROS_SLUG, type Card, type Incident, type OpenSignal, withCardPriority } from "@boros/shared";
import { z } from "zod";
import { watchdogDir } from "../cli/watchdog";
import type { Heart } from "../heart";
import { effectiveRisk } from "../scheduler/risk";

/** The detector name of the incidents the watchdog recorded (HEART-172). */
export const WATCHDOG_INCIDENT = "watchdog";

/** The folder where the watchdog writes its incident files (apps/watchdog/src/restore.ts INCIDENTS_DIR). */
export function watchdogIncidentsDir(home: string): string {
  return join(watchdogDir(home), "incidents");
}

/** kv key of what the heart did with one watchdog incident, so a file read twice is filed once. */
const FILED = "watchdog.incident.";

/** A heart that ticked within this long is healthy enough to file the watchdog's incidents. */
export const HEALTHY_TICK_MS = 5 * 60_000;

const Step = z.object({ at: z.string(), kind: z.string(), detail: z.string() });

/** A ladder episode (apps/watchdog/src/incident-file.ts IncidentFile): only the fields the heart reads. */
const EpisodeFile = z.object({
  source: z.literal("watchdog"),
  id: z.string().regex(/^[\w.-]+$/),
  at: z.string(),
  kind: z.string(),
  steps: z.array(Step).min(1),
  logTail: z.array(z.string()).default([]),
  versions: z
    .object({
      heart: z.string().nullable().default(null),
      previousHeart: z.string().nullable().default(null),
      node: z.string().nullable().default(null),
    })
    .default({ heart: null, previousHeart: null, node: null }),
});

/** What the repair agent did for an incident (apps/watchdog/src/repair.ts finish): only the fields the heart reads. */
const RepairReport = z.object({
  ending: z.string().optional(),
  branch: z.string().optional(),
  commits: z.number().optional(),
  pullRequest: z.string().nullable().optional(),
  problem: z.string().nullable().optional(),
  report: z.string().optional(),
  patch: z.string().optional(),
});
export type RepairReport = z.infer<typeof RepairReport>;

/**
 * An incident of the database repair or of the repair agent (apps/watchdog/src/restore.ts Incident), also what older
 * watchdogs write. `repairing` is set while a repair agent works on it; `repair` is its report once it ended.
 */
const RepairFile = z.object({
  at: z.string(),
  kind: z.string(),
  detail: z.string(),
  repairing: z.string().optional(),
  repair: RepairReport.optional(),
});

/**
 * How long the heart waits for a repair agent's report on an incident marked `repairing`: the agent's time limit
 * (apps/watchdog/src/repair.ts REPAIR_TIMEOUT_MS, 60 minutes) and a margin. A mark older than this was left by a
 * watchdog that never finished its agent: the incident is filed without the report rather than never.
 */
export const REPAIR_REPORT_WAIT_MS = 2 * 60 * 60_000;

/** One watchdog incident, as the heart files it. */
export interface WatchdogIncident {
  id: string;
  at: string;
  kind: string;
  steps: Array<z.infer<typeof Step>>;
  logTail: string[];
  versions: { heart: string | null; previousHeart: string | null; node: string | null };
  /** What the repair agent did for the incident, when one worked on it. */
  repair: RepairReport | null;
  /** Since when a repair agent works on it (its report not there yet), else null. */
  repairing: string | null;
}

const Filed = z.object({ incident: z.number().int(), steps: z.number().int(), card: z.string().nullable() });
type Filed = z.infer<typeof Filed>;

/** The incident in a file's text, or null when it is neither shape. */
export function parseWatchdogIncident(text: string, name: string): WatchdogIncident | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const episode = EpisodeFile.safeParse(raw);
  if (episode.success) return { ...episode.data, repair: null, repairing: null };
  const repair = RepairFile.safeParse(raw);
  if (!repair.success) return null;
  return {
    id: name.replace(/\.json$/, ""),
    at: repair.data.at,
    kind: repair.data.kind,
    steps: [{ at: repair.data.at, kind: repair.data.kind, detail: repair.data.detail }],
    logTail: [],
    versions: { heart: null, previousHeart: null, node: null },
    repair: repair.data.repair ?? null,
    repairing: repair.data.repairing ?? null,
  };
}

/** How often a running heart looks for new watchdog incident files. */
export const WATCHDOG_INCIDENTS_EVERY_MS = 60_000;

const timers = new WeakMap<Heart, ReturnType<typeof setInterval>>();

/** Looks for the watchdog's incident files every `everyMs` until stopWatchdogIncidents. */
export function watchWatchdogIncidents(heart: Heart, everyMs = WATCHDOG_INCIDENTS_EVERY_MS): void {
  stopWatchdogIncidents(heart);
  const timer = setInterval(() => void fileWatchdogIncidents(heart), everyMs);
  timer.unref?.();
  timers.set(heart, timer);
}

export function stopWatchdogIncidents(heart: Heart): void {
  const timer = timers.get(heart);
  if (timer) clearInterval(timer);
  timers.delete(heart);
}

/** Each heart's filing under way: two rounds never file the same files at once. */
const running = new WeakMap<Heart, Promise<string[]>>();

/**
 * Files the watchdog's incident files once the heart is healthy (it ticked within HEALTHY_TICK_MS): each incident
 * goes through the incidents service once (detector `watchdog`, keyed by the file's episode id), its issue becomes a
 * critical FIX card in boros's own project, and the file is removed. A file written again for the same episode only
 * raises the incident's count; it never opens a second incident, issue or card. A file whose card could not be
 * filed stays for the next round. Never throws; returns the ids of the incidents it removed.
 */
export function fileWatchdogIncidents(heart: Heart): Promise<string[]> {
  const known = running.get(heart);
  if (known) return known;
  const run = fileAll(heart)
    .catch((e: unknown) => {
      heart.d.log?.warn(`watchdog incidents: ${e instanceof Error ? e.message : String(e)}`);
      return [];
    })
    .finally(() => running.delete(heart));
  running.set(heart, run);
  return run;
}

async function fileAll(heart: Heart): Promise<string[]> {
  const last = heart.lastTickAt;
  if (!last || heart.now().getTime() - last.getTime() > HEALTHY_TICK_MS) return [];
  const dir = watchdogIncidentsDir(heart.d.paths.home);
  // The ladder's episodes (apps/watchdog/src/incident-file.ts EPISODES_DIR), then the repairs' incidents.
  const files = [join(dir, "episodes"), dir].flatMap((folder) =>
    existsSync(folder)
      ? readdirSync(folder)
          .filter((f) => f.endsWith(".json"))
          .sort()
          .map((name) => ({ name, file: join(folder, name) }))
      : [],
  );
  const removed: string[] = [];
  for (const { name, file } of files) {
    const incident = parseWatchdogIncident(readFileSync(file, "utf8"), name);
    if (!incident) {
      // A file the heart cannot read would be read again forever: it is kept aside for whoever looks.
      heart.d.log?.warn(`watchdog incident ${file} is not an incident: kept as ${file}.invalid`);
      renameSync(file, `${file}.invalid`);
      continue;
    }
    if (awaitsRepair(heart, incident)) continue;
    try {
      if (await fileOne(heart, incident)) {
        rmSync(file, { force: true });
        removed.push(incident.id);
      }
    } catch (e) {
      heart.d.log?.warn(
        `could not file the watchdog incident ${incident.id}, next try later: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  return removed;
}

/**
 * Whether a repair agent still works on the incident: its file stays until the watchdog adds the agent's report, so
 * the report reaches the FIX card and the watchdog still finds the file to add it to.
 */
function awaitsRepair(heart: Heart, w: WatchdogIncident): boolean {
  if (w.repairing === null) return false;
  const since = Date.parse(w.repairing);
  if (Number.isNaN(since) || heart.now().getTime() - since >= REPAIR_REPORT_WAIT_MS) {
    heart.d.log?.warn(`watchdog incident ${w.id}: no repair report since ${w.repairing}, filed without it`);
    return false;
  }
  return true;
}

/** Files one incident; true once nothing is left to do for its file. */
async function fileOne(heart: Heart, w: WatchdogIncident): Promise<boolean> {
  const key = `${FILED}${w.id}`;
  const raw = heart.d.db.kvGet(key);
  let filed: Filed | null = raw ? Filed.parse(JSON.parse(raw)) : null;
  if (!filed) {
    const incident = raise(heart, w);
    filed = { incident: incident.id, steps: w.steps.length, card: null };
    heart.d.db.kvSet(key, JSON.stringify(filed));
  } else if (w.steps.length > filed.steps) {
    // The episode went on after the heart filed it: the same incident, seen again while it is open.
    const open = heart.incidents.get(filed.incident);
    if (open && open.state !== "resolved") {
      const incident = raise(heart, w);
      const issues = heart.problemIssues();
      if (issues.cardOf(incident.id))
        heart.inBackground(issues.repeated(incident), `the issue of watchdog incident ${incident.id}`);
    }
    filed = { ...filed, steps: w.steps.length };
    heart.d.db.kvSet(key, JSON.stringify(filed));
  }
  if (filed.card !== null) return true;
  const incident = heart.incidents.get(filed.incident);
  if (!incident) return true;
  const card = await fixCardOf(heart, w, incident);
  if (card === undefined) return true;
  heart.d.db.kvSet(key, JSON.stringify({ ...filed, card: card.id }));
  return true;
}

/**
 * Records one occurrence of the episode on its incident (detector `watchdog`, keyed by the episode id), raised and
 * cleared in one pass like a heart problem (`raiseProblem`): the episode is over by the time the heart reads it, so
 * the incident resolves once no new step came for `incidents.quietMinutes`. Its opening is told by the incident
 * consumer. Returns the incident.
 */
function raise(heart: Heart, w: WatchdogIncident): Incident {
  const signal = signalOf(heart, w);
  const change = heart.incidents
    .follow({ raised: [signal], cleared: [signal] }, [])
    .find((c) => c.incident.detector === WATCHDOG_INCIDENT && c.incident.key === w.id);
  const incident =
    change?.incident ??
    heart.incidents.open().find((i) => i.detector === WATCHDOG_INCIDENT && i.key === w.id);
  if (!incident) throw new Error(`the incident of watchdog episode ${w.id} was not recorded`);
  return incident;
}

function signalOf(heart: Heart, w: WatchdogIncident): OpenSignal {
  const last = w.steps.at(-1);
  const title = `Watchdog: ${w.kind} of the heart`;
  const body = (last?.detail ?? w.kind).slice(0, 300);
  const at = heart.now().toISOString();
  return {
    detector: WATCHDOG_INCIDENT,
    key: w.id,
    project: BOROS_SLUG,
    card: null,
    severity: "critical",
    summary: `${title}: ${body}`.replace(/\s+/g, " ").slice(0, 300),
    evidence: {
      events: [],
      facts: {
        title,
        body,
        began: w.at,
        steps: w.steps.map((s) => s.kind).join(", "),
        heartVersion: w.versions.heart,
        previousVersion: w.versions.previousHeart,
        node: w.versions.node,
      },
    },
    openedAt: at,
    seenAt: at,
  };
}

/**
 * The critical FIX card of the incident, on its own issue through the incidents service
 * (`IncidentFollowUp.fixCard`), filed once per incident. Undefined when boros has no project of its own to file it in
 * (nothing to retry).
 */
async function fixCardOf(heart: Heart, w: WatchdogIncident, incident: Incident): Promise<Card | undefined> {
  const home = heart.problemHome();
  if (!home) return undefined;
  const { project, repo } = home;
  return heart.filing(project, async () => {
    const all = await heart.backend.listCards(project);
    const [id = ""] = heart.cardIds.assign(
      project.slug,
      all.map((c) => c.id),
      ["FIX-?"],
    );
    const first = w.steps[0]?.detail ?? w.kind;
    const draft: Card = withCardPriority(
      {
        id,
        title: `Watchdog incident: ${w.kind} of the heart: ${first.replace(/\s+/g, " ").slice(0, 80)}`,
        project: project.slug,
        repo: repo.name,
        type: "fix",
        risk: "low",
        status: "ready",
        version: "v1",
        priorityCritical: true,
        skills: [],
        dependsOn: [],
        consumes: [],
        produces: [],
        writeScope: ["apps/heart/src/**"],
        tokenBudget: 100_000,
        acceptance: [
          `The cause of the watchdog's ${w.kind} of the heart (incident ${incident.id}, ${w.at}) is found and fixed: ${first.slice(0, 300)}`,
          "A test reproduces the problem and passes after the fix.",
          "The project's checks pass.",
        ],
        references: [],
        createdAt: heart.now().toISOString(),
      },
      "critical",
    );
    const fix = { ...draft, risk: effectiveRisk(draft, project.slug, heart.d.settings.get()) };
    const card = await heart.problemIssues().fixCard(incident, fix, {
      create: (c) => heart.backend.createCard(project, c),
      update: (c) => heart.backend.updateCard(project, c),
    });
    await heart.backend.comment(project, card, evidenceComment(w)).catch((e: unknown) => {
      heart.d.log?.warn(
        `could not comment on ${card.id} with the watchdog's evidence: ${e instanceof Error ? e.message : String(e)}`,
      );
    });
    heart.noteForHead(project.slug, `A watchdog incident became ${card.id}: ${card.title}.`);
    return card;
  });
}

/** How much of the repair agent's patch the comment keeps (a GitHub comment holds at most 65536 characters). */
const PATCH_CHARS = 20_000;

/** The repair agent's report (masked by the watchdog): its ending, branch, pull request, problem, report and patch. */
function repairSection(r: RepairReport): string[] {
  const facts = [
    r.ending ? `- ending: ${r.ending}` : null,
    r.branch ? `- branch: ${r.branch}` : null,
    r.commits !== undefined ? `- commits: ${r.commits}` : null,
    r.pullRequest ? `- pull request: ${r.pullRequest}` : null,
    r.problem ? `- problem: ${r.problem}` : null,
  ].filter((l): l is string => l !== null);
  const patch =
    r.patch && r.patch.length > PATCH_CHARS
      ? `${r.patch.slice(0, PATCH_CHARS)}\n… (cut: ${r.patch.length} characters in the incident file)`
      : r.patch;
  return [
    "",
    "### The repair agent",
    "",
    ...facts,
    ...(r.report ? ["", r.report.trim()] : []),
    ...(patch ? ["", "```diff", patch, "```"] : []),
  ];
}

/** The watchdog's steps, versions, the heart's log tail and the repair agent's report (masked by the watchdog). */
export function evidenceComment(w: WatchdogIncident): string {
  const steps = w.steps.map((s) => `- ${s.at} ${s.kind}: ${s.detail}`);
  const versions = [
    `- heart: ${w.versions.heart ?? "unknown"}`,
    `- previous heart: ${w.versions.previousHeart ?? "unknown"}`,
    `- watchdog's Node: ${w.versions.node ?? "unknown"}`,
  ];
  return [
    "### Found by the watchdog",
    "",
    ...steps,
    "",
    "### Versions",
    "",
    ...versions,
    ...(w.logTail.length > 0 ? ["", "### The heart's log tail", "", "```", ...w.logTail, "```"] : []),
    ...(w.repair ? repairSection(w.repair) : []),
  ].join("\n");
}
