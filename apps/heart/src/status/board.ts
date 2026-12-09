import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Card,
  type CardDetails,
  type CardStatus,
  type ChatMessage,
  displayCardRef,
  fileSafeCardRef,
  type Project,
} from "@boros/shared";
import type { Db } from "../db/database";
import { Git } from "../git";
import type { CardRunner } from "../pipeline/runner";
import { producedContracts, unproducedContracts, unproducedReason } from "../scheduler/preflight";
import type { SessionManager } from "../sessions/manager";
import { parseFangReport } from "../sessions/protocol";
import { maskSecrets } from "../transcripts/mask";

export interface StatusChat {
  id: string;
  kind: "boros" | "card" | "free";
  cardId: string | null;
  title: string;
}

/** Entries of a running card's transcript kept in its status file. */
export const TRANSCRIPT_ENTRIES = 50;
const MAX_ENTRY = 2_000;
const CARDS_FILE = "cards.md";
const CHATS_FILE = "chats.md";
const FINISHED: CardStatus[] = ["done", "cancelled"];
/** Cards with a live fang: they get a transcript file. */
const ACTIVE: CardStatus[] = ["in_progress", "review", "needs_decision", "awaiting_approval", "merging"];
/** Cards that cannot move without someone: they go into the head's facts on every message. */
const STUCK: CardStatus[] = ["needs_decision", "blocked", "awaiting_approval"];
/** System messages that report a failure. */
const ERROR = /^(error:|Stopped:|boros stopped this card|The write failed|Writing your write_request failed)/;

interface CardState {
  card: Card;
  question: string | null;
  error: string | null;
  tokens: number | null;
  report: string | null;
  fang: string | null;
}

/**
 * The cards of a project as their head sees them (ADR 0012): one masked file with every unfinished card, and the
 * last transcript entries of each active one, under ~/.boros/status/<project>. Only heads can read them.
 */
export class StatusBoard {
  private timers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly d: {
      db: Db;
      sessions: SessionManager;
      runner: CardRunner;
      statusDir: string;
      worktreesDir: string;
      /** The project's open head chats (ADR 0027). */
      chats?: (project: string) => StatusChat[];
      /**
       * Whether a project has one repository: its cards are shown `#12`, otherwise `repo#12` (ADR 0035). Absent:
       * always `repo#12`.
       */
      singleRepo?: (project: string) => boolean;
      /** What the machine currently stops (a low disk), shown at the top; null when nothing. */
      machine?: () => string | null;
      now: () => Date;
    },
  ) {}

  /** How a card is named in the project's status files. */
  private ref(project: string, id: string): string {
    return displayCardRef(id, this.d.singleRepo?.(project) ?? false);
  }

  /** A card's heading name: its reference, and the old id it had before ADR 0035. */
  private name(project: string, card: Card): string {
    return `${this.ref(project, card.id)}${card.alias ? ` (formerly ${card.alias})` : ""}`;
  }

  dir(project: string): string {
    return join(this.d.statusDir, project);
  }

  /** Refresh soon: events come in bursts (a turn records many messages). */
  schedule(project: Project, delayMs = 500): void {
    if (this.timers.has(project.slug)) return;
    const timer = setTimeout(() => {
      this.timers.delete(project.slug);
      void this.write(project).catch(() => {});
    }, delayMs);
    timer.unref?.();
    this.timers.set(project.slug, timer);
  }

  stop(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  /** Write the project's status files now. */
  async write(project: Project): Promise<void> {
    const dir = this.dir(project.slug);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const states = this.states(project.slug);
    const all = this.d.db
      .all<{ json: string }>("SELECT json FROM cards WHERE project = ?", project.slug)
      .map((r) => JSON.parse(r.json) as Card);
    const produced = producedContracts(all);
    const unproduced = unproducedContracts(all);
    const sections: string[] = [];
    for (const s of states) sections.push(await this.section(project, s, unproduced.get(s.card.id)));
    const finished = all
      .filter((c) => FINISHED.includes(c.status))
      .sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }))
      .map((c) => this.ref(project.slug, c.id));
    const head = [
      `# Cards of ${project.name} (${project.slug})`,
      `Updated ${this.d.now().toISOString()}. Unfinished cards only; done and cancelled cards are on the board.`,
      this.d.machine?.() ?? "",
      finished.length > 0 ? `Done and cancelled cards: ${finished.join(", ")}` : "",
      // Verbatim, one per line: a consumes must copy one of them exactly (FIX-13).
      produced.length > 0
        ? `Contracts produced by unfinished or done cards (copy them exactly into consumes):\n${produced.map((c) => `- ${c}`).join("\n")}`
        : "No card produces a contract yet: use dependsOn when only the order matters.",
    ]
      .filter((l) => l !== "")
      .join("\n\n");
    this.save(
      join(dir, CARDS_FILE),
      [head, ...(sections.length ? sections : ["No unfinished cards."])].join("\n\n"),
    );

    this.save(join(dir, CHATS_FILE), this.chatsFile(project));
    const keep = new Set([CARDS_FILE, CHATS_FILE]);
    for (const s of states) {
      if (!s.fang || !ACTIVE.includes(s.card.status)) continue;
      const file = transcriptFile(s.card.id);
      keep.add(file);
      this.save(join(dir, file), this.transcript(project.slug, s.card, s.fang));
    }
    // Only the files the board writes are cleaned up: anything else here (a tool's folder, a note) is not ours.
    for (const f of readdirSync(dir, { withFileTypes: true }))
      if (f.isFile() && isBoardFile(f.name) && !keep.has(f.name)) rmSync(join(dir, f.name), { force: true });
  }

  /** The open chats, each with the card or subject it is shaping (ADR 0027). */
  private chatsFile(project: Project): string {
    const chats = this.d.chats?.(project.slug) ?? [];
    const lines = chats.map((c) => {
      const shaping =
        c.kind === "boros"
          ? "project-wide: the chat project events go to"
          : c.kind === "card"
            ? `card ${c.cardId ? this.ref(project.slug, c.cardId) : "?"}`
            : `subject: ${c.title}`;
      return `- ${oneLine(c.title, 200)} (${c.kind} chat ${c.id}) — shaping ${shaping}`;
    });
    return maskSecrets(
      [
        `# Open chats of ${project.name} (${project.slug})`,
        "Each chat is a conversation with the user; another chat may be shaping the same card, so check before you change one.",
        ...(lines.length ? lines : ["No open chats."]),
      ].join("\n\n"),
    );
  }

  /** One card and its live state, masked like the status file; null when the project's cache has no such card. */
  async details(project: string, ref: string): Promise<CardDetails | null> {
    const row = this.d.db.get<{ json: string }>(
      "SELECT json FROM cards WHERE project = ? AND id = ?",
      project,
      ref,
    );
    // A card made before ADR 0035 is still found by its old id.
    const card = row
      ? (JSON.parse(row.json) as Card)
      : this.d.db
          .all<{ json: string }>("SELECT json FROM cards WHERE project = ?", project)
          .map((r) => JSON.parse(r.json) as Card)
          .find((c) => c.alias === ref);
    if (!card) return null;
    const cardId = card.id;
    const s = this.state(project, card);
    const changed = s.fang ? await this.changedFiles(project, card) : null;
    return maskStrings({
      card: s.card,
      fang: s.fang,
      question: s.question,
      error: s.error,
      tokens: s.tokens,
      report: s.report,
      changedFiles: changed,
      chat: this.d.sessions.chats.latestForCard(project, cardId)?.sessionId ?? null,
      review:
        this.d.db.get<{ id: string }>(
          "SELECT id FROM sessions WHERE project = ? AND card_id = ? AND kind = 'chew' ORDER BY started_at DESC LIMIT 1",
          project,
          cardId,
        )?.id ?? null,
    });
  }

  /** One line per stuck card, for the head's facts on every message. Empty when nothing is stuck. */
  summary(project: string): string {
    const lines = this.states(project)
      .filter((s) => STUCK.includes(s.card.status))
      .map((s) => {
        const why =
          s.card.status === "awaiting_approval"
            ? "waiting for the user's Face ID to merge"
            : (s.question ?? s.error ?? "no reason recorded");
        return `- ${this.ref(project, s.card.id)} (${s.card.status}): ${oneLine(why, 300)}`;
      });
    return lines.length === 0 ? "" : maskSecrets(lines.join("\n"));
  }

  private states(project: string): CardState[] {
    const rows = this.d.db.all<{ json: string }>(
      "SELECT json FROM cards WHERE project = ? ORDER BY id",
      project,
    );
    return rows
      .map((r) => JSON.parse(r.json) as Card)
      .filter((c) => !FINISHED.includes(c.status))
      .sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }))
      .map((card) => this.state(project, card));
  }

  private state(project: string, card: Card): CardState {
    const fang =
      this.d.runner.fangOf(project, card.id) ??
      this.d.db.get<{ id: string }>(
        "SELECT id FROM sessions WHERE project = ? AND card_id = ? AND kind = 'fang' ORDER BY started_at DESC LIMIT 1",
        project,
        card.id,
      )?.id ??
      null;
    const messages = fang ? this.d.sessions.messages(fang) : [];
    const error = [...messages].reverse().find((m) => m.role === "system" && ERROR.test(m.text));
    let report: string | null = null;
    for (const m of [...messages].reverse()) {
      if (m.role !== "assistant" || !m.text.includes("boros-report")) continue;
      const r = parseFangReport(m.text);
      if (r) {
        report = `${r.status}: ${r.summary}`;
        break;
      }
    }
    return {
      card,
      fang,
      question: fang ? this.d.runner.question(fang) : null,
      error: error?.text ?? null,
      tokens: fang ? this.tokens(fang) : null,
      report,
    };
  }

  private tokens(sessionId: string): number | null {
    const live = this.d.sessions.tokens(sessionId);
    if (live > 0) return live;
    const run = this.d.db.get<{ t: number }>(
      "SELECT input_tokens + output_tokens + cache_write_tokens AS t FROM runs WHERE session_id = ? ORDER BY rowid DESC LIMIT 1",
      sessionId,
    );
    return run?.t ?? null;
  }

  private async section(project: Project, s: CardState, unproduced?: string[]): Promise<string> {
    const c = s.card;
    const deps = (card: Card): string => card.dependsOn.map((d) => this.ref(project.slug, d)).join(", ");
    // A backlog card has no scope or fang yet: what it is about, and what update_card may have given it.
    if (c.status === "backlog") {
      const backlog = [
        `## ${this.name(project.slug, c)} ${c.title}`,
        `- status: backlog · lane: ${c.backlog ?? "near-term"}${c.priorityCritical ? " · priority: critical" : ""}`,
        `- repo: ${c.repo} · type: ${c.type}`,
        `- description: ${oneLine(c.description ?? "(none)", MAX_ENTRY)}`,
      ];
      if (c.dependsOn.length > 0) backlog.push(`- depends on: ${deps(c)}`);
      if (c.acceptance.length > 0) backlog.push(acceptanceLines(c));
      return maskSecrets(backlog.join("\n"));
    }
    const lines = [
      `## ${this.name(project.slug, c)} ${c.title}`,
      `- status: ${c.status}`,
      `- repo: ${c.repo} · type: ${c.type} · risk: ${c.risk} · depends on: ${deps(c) || "none"}`,
      // Whole lists: update_card replaces them, so the head needs every entry to add one.
      `- consumes: ${c.consumes.join(", ") || "none"} · produces: ${c.produces.join(", ") || "none"}`,
      `- write scope: ${c.writeScope.join(", ")}`,
      acceptanceLines(c),
    ];
    if (unproduced) lines.push(`- skipped by the scheduler: ${unproducedReason(unproduced)}`);
    if (s.question) lines.push(`- waiting for an answer: ${oneLine(s.question, MAX_ENTRY)}`);
    if (s.error) lines.push(`- last error: ${oneLine(s.error, MAX_ENTRY)}`);
    lines.push(
      `- tokens: ${s.tokens === null ? "not started" : `${s.tokens.toLocaleString("en")} of ${c.tokenBudget.toLocaleString("en")} budget`}`,
    );
    const changed = await this.changedFiles(project.slug, c);
    if (changed) lines.push(`- changed files in the worktree: ${changed.join(", ") || "none"}`);
    if (s.report) lines.push(`- last fang report: ${oneLine(s.report, MAX_ENTRY)}`);
    if (s.fang && ACTIVE.includes(c.status)) lines.push(`- transcript: ${transcriptFile(c.id)}`);
    return maskSecrets(lines.join("\n"));
  }

  /** Files the fang changed, committed or not; null when the card has no worktree. */
  private async changedFiles(project: string, card: Card): Promise<string[] | null> {
    const worktree = this.d.runner.worktreeOf(project, card);
    if (!existsSync(worktree)) return null;
    const git = new Git(worktree);
    const files = new Set<string>();
    const add = (out: string) => {
      for (const f of out.split("\n")) if (f.trim()) files.add(f.trim());
    };
    try {
      // Uncommitted: tracked changes and new files.
      add(await git.run("diff", "--name-only", "HEAD"));
      add(await git.run("ls-files", "--others", "--exclude-standard"));
      // Committed on the card's branch.
      const main = await git.defaultBranch();
      for (const base of [`origin/${main}`, main]) {
        const committed = await git.run("diff", "--name-only", `${base}...HEAD`).catch(() => null);
        if (committed === null) continue;
        add(committed);
        break;
      }
    } catch {
      return null;
    }
    return [...files].sort();
  }

  private transcript(project: string, card: Card, fang: string): string {
    const entries = this.d.sessions
      .messages(fang)
      .slice(-TRANSCRIPT_ENTRIES)
      .map((m) => entry(m));
    return maskSecrets(
      [
        `# ${this.ref(project, card.id)} transcript (last ${TRANSCRIPT_ENTRIES} entries, masked)`,
        ...entries,
      ].join("\n\n"),
    );
  }

  private save(file: string, text: string): void {
    writeFileSync(file, `${text}\n`, { mode: 0o600 });
  }
}

/** A file the board writes and may remove: the cards file or a card's transcript. */
function isBoardFile(name: string): boolean {
  return name === CARDS_FILE || name.endsWith(".transcript.md");
}

/** A card's transcript file: named after a filesystem-safe form of its id (`web-12` for `web#12`, ADR 0035). */
export function transcriptFile(cardId: string): string {
  return `${fileSafeCardRef(cardId)}.transcript.md`;
}

/** Masks every string of a JSON value, one by one: masking the serialised text could break it. */
function maskStrings<T>(value: T): T {
  if (typeof value === "string") return maskSecrets(value) as T;
  if (Array.isArray(value)) return value.map(maskStrings) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskStrings(v)])) as T;
}

function entry(m: ChatMessage): string {
  const text = m.text.length > MAX_ENTRY ? `${m.text.slice(0, MAX_ENTRY)} […]` : m.text;
  return `### ${m.role} · ${m.at}\n${text}`;
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** Every criterion: update_card replaces the whole list. */
function acceptanceLines(card: Card): string {
  return `- acceptance:\n${card.acceptance.map((a) => `  - ${oneLine(a, MAX_ENTRY)}`).join("\n")}`;
}
