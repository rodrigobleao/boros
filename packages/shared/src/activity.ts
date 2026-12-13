import { z } from "zod";
import type { Incident } from "./domain";
import { type EventActor, EventKind } from "./events";
import { SIGNAL_SEVERITIES } from "./signals";

/** How much an activity row asks of the user to look at. */
export const ActivitySeverity = z.enum(SIGNAL_SEVERITIES);
export type ActivitySeverity = z.infer<typeof ActivitySeverity>;

/** GET /api/projects/:slug/activity: the event log newest first, filtered by card, kind and severity. */
export const ActivityQuery = z.object({
  card: z.string().min(1).max(200).optional(),
  kind: EventKind.optional(),
  severity: ActivitySeverity.optional(),
  /** The `seq` of the last row the reader has; the page holds older ones. */
  before: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ActivityQuery = z.infer<typeof ActivityQuery>;

/** One event of the log as the Activity tab lists it. */
export interface ActivityRow {
  seq: number;
  at: string;
  kind: EventKind;
  card: string | null;
  actor: EventActor;
  severity: ActivitySeverity;
  /** One line saying what happened. */
  text: string;
}

export interface ActivityPage {
  /** Newest first. */
  rows: ActivityRow[];
  /** Pass as `before` for the next page; null on the last one. */
  next: number | null;
}

/** How the operator treats one type of incident: it only watches (shadow) or acts. */
export const OPERATOR_MODES = ["shadow", "acting"] as const;
export type OperatorMode = (typeof OPERATOR_MODES)[number];

/** The operator's record for one detector: in shadow mode, how often its proposal matched what happened. */
export interface OperatorModeRow {
  detector: string;
  mode: OperatorMode;
  hits: number;
  misses: number;
}

/** GET /api/projects/:slug/incidents. */
export interface IncidentsView {
  /** Open incidents (not resolved) of the project, oldest first. */
  incidents: Incident[];
  operator: OperatorModeRow[];
}
