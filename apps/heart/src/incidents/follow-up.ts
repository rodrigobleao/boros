import type { Incident, NotificationLevel } from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";
import type { IncidentChange } from "./incidents";
import type { IncidentIssues, IssueRef } from "./issues";
import { postmortemReasons, postmortemTemplate, reasonsText } from "./postmortem";

/** At most one comment about later occurrences per incident and hour. */
export const COMMENT_EVERY_MS = 60 * 60_000;

const ISSUE = "incident.issue.";
const COMMENTED = "incident.commented.";
const CARD = "incident.card.";

const IssueRefJson = z.object({ repo: z.string(), number: z.number().int(), url: z.string() });
const CommentedJson = z.object({ at: z.string(), count: z.number().int() });

export interface IncidentFollowUpDeps {
  db: Db;
  now: () => Date;
  /** Store (and maybe push) one notification at `level`. */
  notify: (title: string, body: string, url: string | undefined, level: NotificationLevel) => void;
  /** Where incident issues live; null: nowhere (no GitHub), so incidents have no issue. */
  issues: () => IncidentIssues | null;
  /** The repository (`owner/repo`) of a project's incident issues; "" is boros itself. Null: none. */
  repoOf: (project: string) => string | null;
  /** Put the incident in its project's digest (one item per incident, kept up to date). */
  digest: (incident: Incident, item: { title: string; detail: string }) => void;
  warn: (line: string) => void;
}

/**
 * What follows an incident (HEART-158): one notification per state change and none for repeats, pushed only when the
 * incident is critical; one GitHub issue per incident, with at most one comment per hour about later occurrences;
 * a postmortem when it resolves after being critical, losing data, lasting over an hour or being found by the user
 * first; and one item in the project's digest. GitHub failures never reach the caller: they are logged.
 */
export class IncidentFollowUp {
  /** Issues being opened: a comment or a fix waits for its issue instead of opening a second one. */
  private readonly opening = new Map<number, Promise<IssueRef | null>>();

  constructor(private readonly d: IncidentFollowUpDeps) {}

  /** A state change: notified at once (before the first await), then its issue and digest item. */
  async changed(change: IncidentChange): Promise<void> {
    const { incident, to } = change;
    const reasons = to === "resolved" ? postmortemReasons(incident, this.d.now()) : [];
    const title = titleOf(incident);
    const level: NotificationLevel = incident.severity === "critical" ? "time_sensitive" : "passive";
    const url = urlOf(incident);
    if (change.from === null) this.d.notify(title, bodyOf(incident), url, level);
    else {
      const due = reasons.length > 0 ? ` Postmortem due: ${reasonsText(reasons)}.` : "";
      this.d.notify(`${title}: ${to}`, `${occurrences(incident)}.${due}`, url, level);
    }
    this.d.digest(incident, {
      title: `Incident ${incident.id} ${to}: ${title}`,
      detail: `${incident.severity}, ${occurrences(incident)}${reasons.length > 0 ? `; postmortem due: ${reasonsText(reasons)}` : ""}`,
    });
    try {
      if (change.from === null) {
        await this.issueOf(incident);
        return;
      }
      const issue = await this.issueOf(incident);
      const issues = this.d.issues();
      if (!issue || !issues) return;
      if (to !== "resolved") {
        await issues.comment(issue, `The incident is ${to} (${occurrences(incident)}).`);
        return;
      }
      await issues.comment(
        issue,
        reasons.length > 0
          ? `Resolved: quiet since ${incident.quietSince ?? incident.lastSeenAt}.\n\n${postmortemTemplate(incident, reasons)}`
          : `Resolved: quiet since ${incident.quietSince ?? incident.lastSeenAt}, ${occurrences(incident)}.`,
      );
      // A fix card owns its issue; an issue waiting for its postmortem stays open until it is written.
      if (reasons.length === 0 && !this.cardOf(incident.id)) await issues.close(issue);
    } catch (e) {
      this.d.warn(`incident ${incident.id}'s issue: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * The incident occurred again while open: no notification, but a comment on its issue with the new count, at most
   * once an hour (counted from its opening, then from the last such comment).
   */
  async repeated(incident: Incident): Promise<void> {
    const last = this.commented(incident);
    const now = this.d.now();
    if (incident.count <= last.count) return;
    if (now.getTime() - Date.parse(last.at) < COMMENT_EVERY_MS) return;
    this.d.db.kvSet(
      `${COMMENTED}${incident.id}`,
      JSON.stringify({ at: now.toISOString(), count: incident.count }),
    );
    try {
      const issue = await this.issueOf(incident);
      const issues = this.d.issues();
      if (!issue || !issues) return;
      const more = incident.count - last.count;
      await issues.comment(
        issue,
        `Seen ${more} more time${more === 1 ? "" : "s"} since ${last.at}: ${incident.count} in all. ${bodyOf(incident)}`,
      );
    } catch (e) {
      this.d.warn(`incident ${incident.id}'s issue: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** The incident's issue, opened once; null when incidents have no issues or it could not be opened. */
  issueOf(incident: Incident): Promise<IssueRef | null> {
    const known = this.d.db.kvGet(`${ISSUE}${incident.id}`);
    if (known) return Promise.resolve(IssueRefJson.parse(JSON.parse(known)));
    const pending = this.opening.get(incident.id);
    if (pending) return pending;
    const run = this.openIssue(incident).finally(() => this.opening.delete(incident.id));
    this.opening.set(incident.id, run);
    return run;
  }

  /** The incident's issue became this fix card: the card's run owns the issue from now on. */
  becameCard(incidentId: number, card: string): void {
    this.d.db.kvSet(`${CARD}${incidentId}`, card);
  }

  /** The fix card the incident's issue became, if it did. */
  cardOf(incidentId: number): string | null {
    return this.d.db.kvGet(`${CARD}${incidentId}`) ?? null;
  }

  private async openIssue(incident: Incident): Promise<IssueRef | null> {
    const issues = this.d.issues();
    const repo = this.d.repoOf(incident.project);
    if (!issues || !repo) return null;
    try {
      const issue = await issues.open(
        repo,
        `[${incident.severity}] ${titleOf(incident)}`,
        issueBody(incident),
      );
      this.d.db.kvSet(`${ISSUE}${incident.id}`, JSON.stringify(issue));
      return issue;
    } catch (e) {
      this.d.warn(
        `could not open incident ${incident.id}'s issue: ${e instanceof Error ? e.message : String(e)}`,
      );
      return null;
    }
  }

  private commented(incident: Incident): { at: string; count: number } {
    const raw = this.d.db.kvGet(`${COMMENTED}${incident.id}`);
    return raw ? CommentedJson.parse(JSON.parse(raw)) : { at: incident.openedAt, count: 1 };
  }
}

/** The incident's short title: the reporter's own (`facts.title`), or its summary. */
export function titleOf(incident: Incident): string {
  const title = incident.evidence.facts.title;
  return typeof title === "string" && title !== "" ? title : incident.summary.slice(0, 120);
}

function bodyOf(incident: Incident): string {
  const body = incident.evidence.facts.body;
  return (typeof body === "string" ? body : incident.summary).slice(0, 300);
}

function urlOf(incident: Incident): string | undefined {
  const url = incident.evidence.facts.url;
  if (typeof url === "string" && url.startsWith("/")) return url;
  return incident.project ? `/p/${incident.project}/board` : undefined;
}

function occurrences(incident: Incident): string {
  return `${incident.count} occurrence${incident.count === 1 ? "" : "s"} since ${incident.openedAt.slice(0, 16)} UTC`;
}

function issueBody(incident: Incident): string {
  const facts = Object.entries(incident.evidence.facts)
    .filter(([k]) => k !== "title" && k !== "body" && k !== "url")
    .map(([k, v]) => `- ${k}: ${String(v)}`);
  return [
    `**Severity:** ${incident.severity}`,
    "",
    bodyOf(incident),
    "",
    `Incident ${incident.id}, opened ${incident.openedAt} by the \`${incident.detector}\` detector.`,
    "",
    "Later occurrences raise its count; boros comments here at most once an hour about them, and closes the issue once the problem stayed quiet.",
    ...(facts.length > 0 ? ["", "### Evidence", "", ...facts] : []),
    ...(incident.evidence.events.length > 0 ? ["", `Events: ${incident.evidence.events.join(", ")}`] : []),
  ].join("\n");
}
