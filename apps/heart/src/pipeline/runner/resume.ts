import { z } from "zod";
import type { Db } from "../../db/database";

/** The agents of a card's run that a restart can resume. */
export type ResumableKind = "fang" | "chew";

/** Why a run was cut short when nothing recorded a reason: the heart's process died. */
export const CRASH_REASON = "boros stopped unexpectedly (a crash, a reboot or a kill) while this card ran.";

/** Why a run was cut short by a self-update past its drain deadline. */
export const DRAIN_REASON =
  "boros restarted to update itself (its drain deadline passed) while this card ran.";

const Remembered = z.object({ session: z.string(), cwd: z.string() });

const sessionKey = (kind: ResumableKind, project: string, card: string) =>
  `resumable.${kind}:${project}/${card}`;
const reasonKey = (project: string, card: string) => `restart.reason:${project}/${card}`;

/** An agent session a dead process left in the middle of a card's run, to resume. */
export interface InterruptedSession {
  /** The heart's id of the session: its history and cost carry on under it. */
  session: string;
  /** The runtime's own id of the session, to resume it with its whole context. */
  runtimeSessionId: string;
}

/**
 * The agent sessions a card's run is in the middle of, kept in the database. A run forgets them when it ends; when
 * the heart's process ends first (a drain restart, a crash) they are left behind, and the card's next run resumes
 * them with their whole context instead of starting over.
 */
export class ResumableSessions {
  constructor(private readonly db: Db) {}

  remember(kind: ResumableKind, project: string, card: string, session: string, cwd: string): void {
    this.db.kvSet(sessionKey(kind, project, card), JSON.stringify({ session, cwd }));
  }

  forget(kind: ResumableKind, project: string, card: string): void {
    this.db.kvSet(sessionKey(kind, project, card), "");
  }

  /**
   * The session an earlier process left in the middle of the card's run, when it ran in the same folder (a runtime
   * finds its sessions by their working directory) and its runtime had given it an id. Null otherwise.
   */
  interrupted(kind: ResumableKind, project: string, card: string, cwd: string): InterruptedSession | null {
    const value = this.db.kvGet(sessionKey(kind, project, card));
    if (!value) return null;
    let parsed: z.infer<typeof Remembered>;
    try {
      const result = Remembered.safeParse(JSON.parse(value));
      if (!result.success) return null;
      parsed = result.data;
    } catch {
      // Not JSON: the heart wrote it, so this never happens; a fresh session is the safe fallback.
      return null;
    }
    if (parsed.cwd !== cwd) return null;
    const row = this.db.get<{ runtime_session_id: string | null }>(
      "SELECT runtime_session_id FROM sessions WHERE id = ?",
      parsed.session,
    );
    if (!row?.runtime_session_id) return null;
    return { session: parsed.session, runtimeSessionId: row.runtime_session_id };
  }

  /** Record why the card's run is about to be cut short (before a restart that cannot wait for it). */
  setReason(project: string, card: string, reason: string): void {
    this.db.kvSet(reasonKey(project, card), reason);
  }

  /** Why the card's last run was cut short, read once: the recorded reason, or a crash when none was recorded. */
  takeReason(project: string, card: string): string {
    const reason = this.db.kvGet(reasonKey(project, card));
    this.db.kvSet(reasonKey(project, card), "");
    return reason || CRASH_REASON;
  }
}

/** Where the card's branch stands after the restart, for the resumed agent's first message. */
export interface RestartHead {
  branch: string;
  head: string;
  subject: string;
  base: string;
  baseHead: string;
}

function where(h: RestartHead): string {
  return `Your worktree is the same folder, on branch \`${h.branch}\`, now at HEAD \`${h.head}\` (${h.subject}); boros committed whatever was left uncommitted. \`${h.base}\` is at \`${h.baseHead}\`.`;
}

/** The first message to a fang resumed after a restart: why it restarted and where the branch stands now. */
export function fangRestartMessage(reason: string, h: RestartHead): string {
  return [
    "### boros restarted while you worked",
    `**Why:** ${reason}`,
    `You are the same session: everything said so far is kept. ${where(h)}`,
    "Whatever you were waiting for (a command, an answer, a request) did not finish: check the worktree, ask again what you still need, and continue where you stopped. When the card is finished, end with the boros-report block.",
  ].join("\n\n");
}

/** The first message to a reviewer resumed after a restart: the branch may have moved since it began. */
export function chewRestartMessage(reason: string, h: RestartHead): string {
  return [
    "### boros restarted while you reviewed",
    `**Why:** ${reason}`,
    `You are the same session: everything said so far is kept. ${where(h)}`,
    `The change may differ from the diff you were given: review it as it stands now (\`git diff ${h.base}...HEAD\`). Finish with the boros-verdict block.`,
  ].join("\n\n");
}

/** The first message to the fresh fang that replaces one whose runtime refused to resume it. */
export function freshAfterRestartMessage(reason: string, task: string): string {
  return [
    "### boros restarted while this card ran",
    `**Why:** ${reason}`,
    "The earlier agent session could not be resumed: you start a fresh one on the card's branch, as your instructions describe.",
    task,
  ].join("\n\n");
}

/** The issue's note when a runtime refused to resume one of the card's sessions. */
export function freshSessionNote(kind: ResumableKind, reason: string): string {
  const who = kind === "fang" ? "agent" : "review";
  return `### boros could not resume this card's ${who} session\n\n${reason}\n\nThe runtime refused to resume the earlier session, so the ${who} continues in a fresh session on the card's branch${kind === "fang" ? ", with the retry brief" : ""}.`;
}
