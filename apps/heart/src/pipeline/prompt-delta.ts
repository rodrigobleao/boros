/**
 * Deltas for the turns of a fang session (boros#1283): a session keeps everything it was told, so a later turn only
 * needs what changed. A `### ` section already sent unchanged in the session is left out, and a changed acceptance
 * criterion or write scope is sent whole. Every delta turn still names the branch, the pull request and where the
 * hard constraints are, and a session with no record (new, restarted, rescued) gets its turn untouched.
 */

/** What a turn needs to know about the card, beside its text. */
export interface DeltaContext {
  branch: string | null;
  /** The pull request's number, when one is open. */
  pr: number | null;
  acceptance: string[];
  writeScope: string[];
}

/** A section shorter than this is cheaper to repeat than to point at. */
const MIN_SECTION = 160;

interface Sent {
  sections: Map<string, string>;
  acceptance: string;
  writeScope: string;
}

export interface DeltaTurn {
  /** What to send. */
  text: string;
  /** The size of the message the turn would have sent without the delta, in characters. */
  fullSize: number;
  /** The size of `text`. */
  size: number;
  /** Whether it is a delta (the session had a record) rather than the full turn. */
  delta: boolean;
  /** Record the turn as sent: call it once the turn was accepted, so a refused one is sent again in full. */
  commit: () => void;
}

/** `### ` sections of a message: the heading line, and the text up to the next section or the end. */
function sectionsOf(message: string): Array<{ heading: string | null; text: string }> {
  const parts = message.split(/\n\n(?=### )/);
  return parts.map((text, i) => {
    const heading = text.startsWith("### ") ? (text.split("\n", 1)[0] ?? null) : null;
    return { heading: i === 0 && heading === null ? null : heading, text };
  });
}

export class PromptDeltas {
  private readonly sent = new Map<string, Sent>();

  /** A session that starts again (restart, rescue, a switch of AI) has been told nothing. */
  forget(sessionId: string): void {
    this.sent.delete(sessionId);
  }

  turn(sessionId: string, message: string, ctx: DeltaContext): DeltaTurn {
    const before = this.sent.get(sessionId);
    const sections = sectionsOf(message);
    const next: Sent = {
      sections: new Map(before?.sections),
      acceptance: JSON.stringify(ctx.acceptance),
      writeScope: JSON.stringify(ctx.writeScope),
    };
    for (const s of sections) if (s.heading !== null) next.sections.set(s.heading, s.text);
    const commit = () => {
      this.sent.set(sessionId, next);
    };
    if (!before)
      return { text: message, fullSize: message.length, size: message.length, delta: false, commit };

    const kept: string[] = [];
    const omitted: string[] = [];
    for (const s of sections) {
      if (s.heading !== null && s.text.length >= MIN_SECTION && before.sections.get(s.heading) === s.text) {
        omitted.push(s.heading.replace(/^### /, "").replace(/\s*\(.*$/, ""));
      } else kept.push(s.text);
    }
    const lines: string[] = [kept.join("\n\n")];
    if (omitted.length > 0)
      lines.push(`(Unchanged since your earlier turn, left out: ${omitted.join("; ")}.)`);
    if (before.acceptance !== next.acceptance)
      lines.push(
        `### Acceptance criteria (changed, in full)\n${ctx.acceptance.map((c, i) => `${i + 1}. ${c}`).join("\n")}`,
      );
    if (before.writeScope !== next.writeScope)
      lines.push(`### Write scope (changed, in full)\n${ctx.writeScope.map((f) => `- ${f}`).join("\n")}`);
    lines.push(
      `Branch ${ctx.branch ?? "unknown"}${ctx.pr === null ? "" : `, PR #${ctx.pr}`}. Your write scope and the Constitution rules in your instructions still bind.`,
    );
    const text = lines.filter((l) => l !== "").join("\n\n");
    return { text, fullSize: message.length, size: text.length, delta: true, commit };
  }
}
