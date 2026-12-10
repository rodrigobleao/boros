import { z } from "zod";
import type { Db } from "../db/database";
import { Git } from "../git";

/**
 * Durable resume after a restart (ADR 0031): what the heart stores about a running card right before its process
 * ends, and what a resumed or fresh agent is told when the card continues after the restart.
 */

/** Why a card's run was checkpointed: the label goes into the checkpoint commit (`checkpoint before <label>`). */
export type CheckpointReason = "self-update" | "SIGTERM" | "SIGINT";

/** The checkpoint a card's run leaves when the heart's process ends on purpose. */
export const Checkpoint = z.object({
  /** The branch's commit after the checkpoint commit (null: the worktree was gone). */
  headSha: z.string().nullable(),
  /** The heart's id of the card's fang session: its history and cost carry on under it. */
  session: z.string().nullable(),
  /** The runtime's own id of that session, to resume it with its whole context. */
  runtimeSessionId: z.string().nullable(),
  /** The worktree the fang ran in: a runtime finds its sessions by their working directory. */
  cwd: z.string(),
  reason: z.enum(["self-update", "SIGTERM", "SIGINT"]),
  /** The question the card was waiting on (needs_decision): the answer resumes the same session. */
  question: z.string().nullable(),
  at: z.string(),
});
export type Checkpoint = z.infer<typeof Checkpoint>;

const PREFIX = "checkpoint:";
const keyOf = (project: string, card: string) => `${PREFIX}${project}/${card}`;

/** Card checkpoints, in the heart's key-value store: one per card, cleared when its run ends. */
export class CardCheckpoints {
  constructor(private readonly db: Db) {}

  save(project: string, card: string, checkpoint: Checkpoint): void {
    this.db.kvSet(keyOf(project, card), JSON.stringify(Checkpoint.parse(checkpoint)));
  }

  /** The card's checkpoint, or null when none is stored (or it cannot be read: a fresh start is the safe side). */
  get(project: string, card: string): Checkpoint | null {
    return parseCheckpoint(this.db.kvGet(keyOf(project, card)));
  }

  has(project: string, card: string): boolean {
    return this.get(project, card) !== null;
  }

  clear(project: string, card: string): void {
    if (this.db.kvGet(keyOf(project, card))) this.db.kvSet(keyOf(project, card), "");
  }

  /** Every stored checkpoint, as `project/card`. */
  keys(): string[] {
    return this.db
      .all<{ key: string; value: string }>(
        "SELECT key, value FROM kv WHERE key LIKE ? AND value != ''",
        `${PREFIX}%`,
      )
      .filter((r) => parseCheckpoint(r.value) !== null)
      .map((r) => r.key.slice(PREFIX.length));
  }
}

function parseCheckpoint(value: string | null): Checkpoint | null {
  if (!value) return null;
  try {
    const parsed = Checkpoint.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    // Only the heart writes it: an unreadable value is treated as no checkpoint, and the card resumes from its branch.
    return null;
  }
}

/** The checkpoint commit's subject. */
export function checkpointMessage(cardId: string, reason: CheckpointReason): string {
  return `wip(${cardId}): checkpoint before ${reason}`;
}

/** Why a checkpointed run was cut short, in words, for the resumed agent and the card's issue. */
export function checkpointReasonText(reason: CheckpointReason): string {
  return reason === "self-update"
    ? "boros restarted to update itself while this card ran; its work was checkpointed first."
    : `boros was stopped (${reason}) while this card ran; its work was checkpointed first.`;
}

/** Where the card's branch stands after the restart. */
export interface ResumeHead {
  branch: string;
  head: string;
  subject: string;
  base: string;
  baseHead: string;
}

const CHECK_FIRST =
  "Your last command may not have finished: run `git status` first and check the worktree before you continue.";

/** To a fang whose turn was aborted for a restart that then did not happen (a failed self-update). */
export const RESTART_CALLED_OFF = [
  "### boros interrupted your turn for a restart that did not happen",
  "boros meant to restart to update itself and committed your work on your branch first, but the update failed: you go on in the same session and worktree.",
  CHECK_FIRST,
  "Then continue where you stopped. When the card is finished, end with the boros-report block.",
].join("\n\n");

/** The first message to a fang resumed in its own runtime session after a restart (checkpoint or crash). */
export function resumedPrompt(reason: string, h: ResumeHead): string {
  return [
    "### boros was interrupted while you worked",
    `**Why:** ${reason}`,
    `You are the same session: everything said so far is kept. Your worktree is the same folder, on branch \`${h.branch}\`, now at HEAD \`${h.head}\` (${h.subject}); boros committed whatever was left uncommitted. \`${h.base}\` is at \`${h.baseHead}\`.`,
    CHECK_FIRST,
    "Then continue where you stopped. When the card is finished, end with the boros-report block.",
  ].join("\n\n");
}

/** The first message to a fang resumed while it waited for the user's answer: the answer, after the interruption. */
export function answeredAfterRestart(reason: string, h: ResumeHead, answer: string): string {
  return [
    "### boros restarted while you waited for an answer",
    `**Why:** ${reason}`,
    `You are the same session. Your worktree is on branch \`${h.branch}\` at HEAD \`${h.head}\` (${h.subject}). ${CHECK_FIRST}`,
    `The user answered: ${answer}`,
  ].join("\n\n");
}

/** What a fresh session that continues an interrupted card is seeded with. */
export interface ResumeSeed {
  /** The base the branch is compared with (origin/<default>). */
  base: string;
  /** `git log --oneline <base>..HEAD`: the work in progress, checkpoint commits included. */
  log: string;
  /** `git diff --stat <base>...HEAD`. */
  diffStat: string;
  /** The last boros-report the card's earlier session wrote, or null. */
  lastReport: string | null;
}

/** Read the seed of a fresh session from the card's worktree. */
export async function resumeSeed(
  worktree: string,
  base: string,
  lastReport: string | null,
): Promise<ResumeSeed> {
  const git = new Git(worktree);
  const log = await git.tryRun("log", "--oneline", "-n", "50", `${base}..HEAD`);
  const stat = await git.tryRun("diff", "--stat", `${base}...HEAD`);
  return {
    base,
    log: log.ok ? log.out : `(git log failed: ${log.out})`,
    diffStat: stat.ok ? stat.out : `(git diff --stat failed: ${stat.out})`,
    lastReport,
  };
}

/**
 * The first message to a fresh session that continues an interrupted card in its worktree, when the earlier session
 * could not be resumed (its transcript is gone, or the runtime refused it): the card's task, the work in progress and
 * the last report.
 */
export function seededPrompt(reason: string, task: string, seed: ResumeSeed): string {
  return [
    "### boros restarted while this card ran",
    `**Why:** ${reason}`,
    "The earlier agent session could not be resumed: you start a fresh session in the same worktree, on the card's branch, with the work done so far. Never start the card over.",
    CHECK_FIRST,
    `#### Work in progress (\`git log --oneline ${seed.base}..HEAD\`)\n\n\`\`\`\n${seed.log || "(no commits yet)"}\n\`\`\``,
    `#### Changes so far (\`git diff --stat ${seed.base}...HEAD\`)\n\n\`\`\`\n${seed.diffStat || "(no changes yet)"}\n\`\`\``,
    seed.lastReport
      ? `#### The earlier session's last report\n\n${seed.lastReport}`
      : "The earlier session wrote no report.",
    task,
  ].join("\n\n");
}

/** The last fenced boros-report among an agent's messages (oldest first), or null. */
export function lastReport(texts: string[]): string | null {
  for (let i = texts.length - 1; i >= 0; i--) {
    const match = /```boros-report[\s\S]*?```/.exec(texts[i] ?? "");
    if (match) return match[0];
  }
  return null;
}

/**
 * What a Claude transcript (`~/.claude/projects/<cwd>/<session>.jsonl`) holds after its last turn, as far as a
 * resume cares (ADR 0031): whether the turn ended in a quota refusal, and whether the work before it is kept.
 */
export interface TranscriptTail {
  /** The last assistant entry is Claude's synthetic quota refusal (`error: "rate_limit"`). */
  quotaRefused: boolean;
  /** The refusal's text (`You've hit your … limit · resets …`), or null. */
  refusal: string | null;
  /** Tool results recorded before the refusal: the work of the interrupted turn is in the transcript. */
  toolResultsBefore: number;
  /** Every entry belongs to one runtime session: resuming it continues the same conversation. */
  sessionIds: string[];
}

const Entry = z
  .object({
    type: z.string(),
    sessionId: z.string().optional(),
    isApiErrorMessage: z.boolean().optional(),
    error: z.unknown().optional(),
    message: z
      .object({
        role: z.string().optional(),
        model: z.string().optional(),
        content: z.union([
          z.string(),
          z.array(z.object({ type: z.string(), text: z.string().optional() }).passthrough()),
        ]),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

/** Read the tail of a Claude transcript (JSON lines); lines that are not entries are skipped. */
export function transcriptTail(jsonl: string): TranscriptTail {
  const entries: Array<z.infer<typeof Entry>> = [];
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = Entry.safeParse(JSON.parse(line));
      if (parsed.success) entries.push(parsed.data);
    } catch {
      // A partial last line (the process died while writing it) is not an entry.
    }
  }
  const assistants = entries.map((e, i) => ({ e, i })).filter(({ e }) => e.type === "assistant");
  const last = assistants.at(-1);
  const quotaRefused = last?.e.isApiErrorMessage === true && last.e.error === "rate_limit";
  const content = last?.e.message?.content;
  const refusal =
    quotaRefused && Array.isArray(content) ? (content.find((c) => c.type === "text")?.text ?? null) : null;
  const before = last ? entries.slice(0, last.i) : entries;
  const toolResultsBefore = before.filter(
    (e) =>
      e.type === "user" &&
      Array.isArray(e.message?.content) &&
      e.message.content.some((c) => c.type === "tool_result"),
  ).length;
  const sessionIds = [...new Set(entries.flatMap((e) => (e.sessionId ? [e.sessionId] : [])))];
  return { quotaRefused, refusal, toolResultsBefore, sessionIds };
}
