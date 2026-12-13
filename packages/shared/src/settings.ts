import { z } from "zod";
import { aisSection } from "./settings/ais";
import { alwaysFeastingSection } from "./settings/alwaysFeasting";
import { archiveSection } from "./settings/archive";
import { cardsSection } from "./settings/cards";
import { commandsSection } from "./settings/commands";
import { detectorsSection } from "./settings/detectors";
import { diskSection } from "./settings/disk";
import { evalsSection } from "./settings/evals";
import { feastSection } from "./settings/feast";
import { githubSection } from "./settings/github";
import { incidentsSection } from "./settings/incidents";
import { interviewSection } from "./settings/interview";
import { lessonsSection } from "./settings/lessons";
import { notificationsSection } from "./settings/notifications";
import { projectsSection } from "./settings/projects";
import { qualitySection } from "./settings/quality";
import { releaseSection } from "./settings/release";
import { routingSection } from "./settings/routing";
import { runtimesSection } from "./settings/runtimes";
import { safetySection } from "./settings/safety";
import { sandboxSection } from "./settings/sandbox";
import { schedulerSection } from "./settings/scheduler";
import { scopeSection } from "./settings/scope";
import { sessionsSection } from "./settings/sessions";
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
};

export const SettingsSchema = z.object(SETTINGS_SECTIONS);
export type Settings = z.infer<typeof SettingsSchema>;

/** The settings sections, in the order of the registry above. */
export const SETTINGS_SECTION_NAMES = Object.keys(SETTINGS_SECTIONS) as (keyof Settings)[];

/** A deep-partial override as stored in boros-settings/settings.yaml. */
export type SettingsOverride = { [K in keyof Settings]?: unknown };
