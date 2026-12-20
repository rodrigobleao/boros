import { z } from "zod";
import { aisSection } from "./settings/ais";
import { alwaysFeastingSection } from "./settings/alwaysFeasting";
import { archiveSection } from "./settings/archive";
import { cardsSection } from "./settings/cards";
import { ciSection } from "./settings/ci";
import { commandsSection } from "./settings/commands";
import { detectorsSection } from "./settings/detectors";
import { diskSection } from "./settings/disk";
import { evalsSection } from "./settings/evals";
import { feastSection } from "./settings/feast";
import { githubSection } from "./settings/github";
import { incidentsSection } from "./settings/incidents";
import { interviewSection } from "./settings/interview";
import { lessonsSection } from "./settings/lessons";
import { loopsSection } from "./settings/loops";
import { notificationsSection } from "./settings/notifications";
import { operatorSection } from "./settings/operator";
import { pipelineSection } from "./settings/pipeline";
import { projectsSection } from "./settings/projects";
import { qualitySection } from "./settings/quality";
import { releaseSection } from "./settings/release";
import { routingSection } from "./settings/routing";
import { runtimesSection } from "./settings/runtimes";
import { safetySection } from "./settings/safety";
import { sandboxSection } from "./settings/sandbox";
import { schedulerSection } from "./settings/scheduler";
import { scopeSection } from "./settings/scope";
import { selfConsumptionSection } from "./settings/selfConsumption";
import { sessionsSection } from "./settings/sessions";
import { sloSection } from "./settings/slo";
import { spendSection } from "./settings/spend";
import { stateSection } from "./settings/state";
import { supervisionSection } from "./settings/supervision";
import { sweepSection } from "./settings/sweep";
import { transcriptsSection } from "./settings/transcripts";
import { webSection } from "./settings/web";

export * from "./settings/ais";
export * from "./settings/common";
export * from "./settings/lessons";
export * from "./settings/notifications";
export * from "./settings/routing";
export * from "./settings/runtimes";
export * from "./settings/sandbox";
export * from "./settings/scheduler";
export * from "./settings/selfConsumption";

/**
 * The settings schema, assembled from one file per section (HEART-175, ADR 0080): section `x` is the schema
 * `xSection` of `settings/x.ts`, and its defaults are `brain/defaults.d/x.yaml`. To add a section, add both files and
 * one line below (and its import above). The order of the lines is the order of the sections in the assembled defaults.
 * This registry only lists sections: two cards that each add one never wait on each other for it.
 */
export const SETTINGS_SECTIONS = {
  runtimes: runtimesSection,
  ais: aisSection,
  routing: routingSection,
  feast: feastSection,
  alwaysFeasting: alwaysFeastingSection,
  selfConsumption: selfConsumptionSection,
  scheduler: schedulerSection,
  quality: qualitySection,
  cards: cardsSection,
  interview: interviewSection,
  commands: commandsSection,
  notifications: notificationsSection,
  transcripts: transcriptsSection,
  archive: archiveSection,
  disk: diskSection,
  state: stateSection,
  projects: projectsSection,
  sandbox: sandboxSection,
  web: webSection,
  github: githubSection,
  release: releaseSection,
  evals: evalsSection,
  safety: safetySection,
  sweep: sweepSection,
  supervision: supervisionSection,
  detectors: detectorsSection,
  incidents: incidentsSection,
  sessions: sessionsSection,
  spend: spendSection,
  scope: scopeSection,
  lessons: lessonsSection,
  operator: operatorSection,
  slo: sloSection,
  ci: ciSection,
  pipeline: pipelineSection,
  loops: loopsSection,
};

export const SettingsSchema = z.object(SETTINGS_SECTIONS);
export type Settings = z.infer<typeof SettingsSchema>;

/** The settings sections, in the order of the registry above. */
export const SETTINGS_SECTION_NAMES = Object.keys(SETTINGS_SECTIONS) as (keyof Settings)[];

/** Whether `entry` (a path, or a section as `section.`) covers the dotted path `path`, or a value inside it. */
function coversSetting(entry: string, path: string): boolean {
  const base = entry.endsWith(".") ? entry.slice(0, -1) : entry;
  return path === base || path.startsWith(`${base}.`);
}

/**
 * Settings the heart reads only when it starts (HEART-157): a change to one applies after a restart. A path ending in
 * `.` names a whole section. Every other value applies at once.
 */
export const RESTART_SETTINGS: readonly string[] = ["web.port", "state."];

/** Whether a change to the dotted settings path `path` applies only after a restart. */
export function needsRestart(path: string): boolean {
  return RESTART_SETTINGS.some((p) => coversSetting(p, path));
}

/**
 * Settings a head or the operator may never change with set_setting (HEART-157): the sandbox, the safety breakers and
 * the risks that wait for the user's approval guard boros against its own agents. A path ending in `.` names a whole
 * section. The user changes them in Settings.
 */
export const LOCKED_SETTINGS: readonly string[] = ["sandbox.", "safety.", "quality.approvalRisks"];

/** Whether the dotted settings path `path` is one set_setting may not change. */
export function lockedSetting(path: string): boolean {
  return LOCKED_SETTINGS.some((p) => coversSetting(p, path));
}

/** A deep-partial override as stored in boros-settings/settings.yaml. */
export type SettingsOverride = { [K in keyof Settings]?: unknown };
