import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Card,
  type CardDetails,
  type CardStatus,
  type ChatMessage,
  displayCardRef,
  displayCardRefs,
  fileSafeCardRef,
  isSingleRepo,
  type Project,
} from "@boros/shared";
import type { Db } from "../db/database";
import { Git } from "../git";
import type { CardRunner } from "../pipeline/runner";
import { worktreeFolder } from "../provisioning/worktrees";
import { producedContracts, unproducedContracts, unproducedReason } from "../scheduler/preflight";
import type { SessionManager } from "../sessions/manager";
import { parseFangReport } from "../sessions/protocol";
import { limiterOf, startLimiterLines } from "../sessions/start-limiter";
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

/** What a fang's messages say about its card, and up to which message they were read. */
interface MessageFacts {
  at: string;
  seq: number;
  error: string | null;
  report: string | null;
}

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
  /** Projects whose files are being written by a scheduled refresh, and those asked again meanwhile. */
  private writing = new Set<string>();
  private again = new Set<string>();
  /** By fang session: its messages are read once, then only the new ones (FIX-120). */
  private readonly facts = new Map<string, MessageFacts>();
  /** The heart stopped: work still ending may ask for a refresh, but nothing is written any more. */
  private stopped = false;

  constructor(
    private readonly d: {
      db: Db;
      sessions: SessionManager;
      runner: CardRunner;
      statusDir: string;
      worktreesDir: string;
      /** The project's open head chats (ADR 0027). */
      chats?: (project: string) => StatusChat[];
      /** What the machine currently stops (a low disk), shown at the top; null when nothing. */
      machine?: () => string | null;
      /** The project's agent slots against scheduler.maxAgents and the files holding its queue (HEART-161). */
      queue?: (project: string) => string[];
      /** Each role's average fixed prompt prefix of the last 7 days and its top parts, one line each (HEART-179). */
      promptSizes?: (project: string) => string[];
      now: () => Date;
    },
  ) {}

  dir(project: string): string {
    return join(this.d.statusDir, project);
  }

  /** Refresh soon: events come in bursts (a turn records many messages). */
  schedule(project: Project, delayMs = 500): void {
    if (this.stopped || this.timers.has(project.slug)) return;
    const timer = setTimeout(() => {
      this.timers.delete(project.slug);
      // Never two refreshes of a project at once: they would pile up faster than they end.
      if (this.writing.has(project.slug)) {
        this.again.add(project.slug);
        return;
      }
      this.writing.add(project.slug);
      void this.write(project)
        .catch(() => {})
        .finally(() => {
          this.writing.delete(project.slug);
          if (this.again.delete(project.slug)) this.schedule(project, delayMs);
        });
    }, delayMs);
    timer.unref?.();
    this.timers.set(project.slug, timer);
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  /** Write the project's status files now. */
  async write(project: Project): Promise<void> {
    if (this.stopped) return;
    const dir = this.dir(project.slug);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const states: CardState[] = [];
    for (const card of this.unfinished(project.slug)) {
      states.push(this.state(project.slug, card));
      // Between cards the heart answers whatever waits for it.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (this.stopped) return;
    const all = this.d.db
      .all<{ json: string }>("SELECT json FROM cards WHERE project = ?", project.slug)
      .map((r) => JSON.parse(r.json) as Card);
    const produced = producedContracts(all);
    const unproduced = unproducedContracts(all);
    // Cards read `#12` in a single-repo project, `repo#12` otherwise (boros#848).
    const single = isSingleRepo(project);
    const sections: string[] = [];
    for (const s of states)
      sections.push(displayCardRefs(await this.section(project, s, unproduced.get(s.card.id)), single));
    const finished = this.d.db
      .all<{ id: string }>(
        "SELECT id FROM cards WHERE project = ? AND status IN ('done', 'cancelled') ORDER BY id",
        project.slug,
      )
      .map((r) => displayCardRef(r.id, single));
    const head = [
      `# Cards of ${project.name} (${project.slug})`,
      `Updated ${this.d.now().toISOString()}. Unfinished cards only; done and cancelled cards are on the board.`,
      this.d.machine?.() ?? "",
      queueSection(this.d.queue?.(project.slug) ?? []),
      this.startsSection(project.slug),
      promptSection(this.d.promptSizes?.(project.slug) ?? []),
      finished.length > 0 ? `Ids of done and cancelled cards (never reuse them): ${finished.join(", ")}` : "",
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
      this.save(join(dir, file), this.transcript(s.card, s.fang, single));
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
            ? `card ${c.cardId ?? "?"}`
            : `subject: ${c.title}`;
      return `- ${oneLine(c.title, 200)} (${c.kind} chat ${c.id}) — shaping ${shaping}`;
    });
    return maskSecrets(
      [
        `# Open chats of ${project.name} (${project.slug})`,
        "Each chat is a conversation with the user; another chat may be shaping the same card, so check before you change one.",
        ...(lines.length ? lines.map((l) => displayCardRefs(l, isSingleRepo(project))) : ["No open chats."]),
      ].join("\n\n"),
    );
  }

  /** One card and its live state, masked like the status file; null when the project's cache has no such card. */
  async details(project: string, cardId: string): Promise<CardDetails | null> {
    const row = this.d.db.get<{ json: string }>(
      "SELECT json FROM cards WHERE project = ? AND id = ?",
      project,
      cardId,
    );
    if (!row) return null;
    const s = this.state(project, JSON.parse(row.json) as Card);
    const changed = s.fang ? await this.changedFiles(project, cardId) : null;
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

  /**
   * One line per stuck card, for the head's facts on every message. Empty when nothing is stuck. Cards read `#12` when
   * `singleRepo` (boros#848).
   */
  summary(project: string, singleRepo = false): string {
    const lines = this.states(project)
      .filter((s) => STUCK.includes(s.card.status))
      .map((s) => {
        const why =
          s.card.status === "awaiting_approval"
            ? "waiting for the user's Face ID to merge"
            : (s.question ?? s.error ?? "no reason recorded");
        return displayCardRefs(`- ${s.card.id} (${s.card.status}): ${oneLine(why, 300)}`, singleRepo);
      });
    return lines.length === 0 ? "" : maskSecrets(lines.join("\n"));
  }

  private states(project: string): CardState[] {
    return this.unfinished(project).map((card) => this.state(project, card));
  }

  private unfinished(project: string): Card[] {
    const rows = this.d.db.all<{ json: string }>(
      "SELECT json FROM cards WHERE project = ? ORDER BY id",
      project,
    );
    return rows
      .map((r) => JSON.parse(r.json) as Card)
      .filter((c) => !FINISHED.includes(c.status))
      .sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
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
    const facts = fang ? this.messageFacts(fang) : null;
    return {
      card,
      fang,
      question: fang ? this.d.runner.question(fang) : null,
      error: facts?.error ?? null,
      tokens: fang ? this.tokens(fang) : null,
      report: facts?.report ?? null,
    };
  }

  /** The fang's last error and last report. Only messages newer than the last look are read. */
  private messageFacts(fang: string): MessageFacts | null {
    const mark = this.d.sessions.lastMessageMark(fang);
    if (!mark) return null;
    const known = this.facts.get(fang);
    if (known && known.seq === mark.seq && known.at === mark.at) return known;
    const facts = { ...mark, error: known?.error ?? null, report: known?.report ?? null };
    for (const m of this.d.sessions.statusMessages(fang, known?.at ?? "")) {
      if (m.role === "system") {
        if (ERROR.test(m.text)) facts.error = m.text;
        continue;
      }
      const r = parseFangReport(m.text);
      if (r) facts.report = `${r.status}: ${r.summary}`;
    }
    this.facts.set(fang, facts);
    return facts;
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
    // A backlog card has no scope or fang yet: what it is about, and what update_card may have given it.
    if (c.status === "backlog") {
      const backlog = [
        `## ${c.id} ${c.title}`,
        `- status: backlog · lane: ${c.backlog ?? "near-term"}${c.priorityCritical ? " · priority: critical" : ""}`,
        `- repo: ${c.repo} · type: ${c.type}`,
        `- description: ${oneLine(c.description ?? "(none)", MAX_ENTRY)}`,
      ];
      if (c.dependsOn.length > 0) backlog.push(`- depends on: ${c.dependsOn.join(", ")}`);
      if (c.acceptance.length > 0) backlog.push(acceptanceLines(c));
      return maskSecrets(backlog.join("\n"));
    }
    const lines = [
      `## ${c.id} ${c.title}`,
      // Critical priority reads the same for every type and status (FIX-111).
      `- status: ${c.status}${c.priorityCritical ? " · priority: critical" : ""}`,
      `- repo: ${c.repo} · type: ${c.type} · risk: ${c.risk} · depends on: ${c.dependsOn.join(", ") || "none"}`,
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
    const changed = await this.changedFiles(project.slug, c.id);
    if (changed) lines.push(`- changed files in the worktree: ${changed.join(", ") || "none"}`);
    if (s.report) lines.push(`- last fang report: ${oneLine(s.report, MAX_ENTRY)}`);
    if (s.fang && ACTIVE.includes(c.status)) lines.push(`- transcript: ${transcriptFile(c.id)}`);
    return maskSecrets(lines.join("\n"));
  }

  /** Files the fang changed, committed or not; null when the card has no worktree. */
  private async changedFiles(project: string, cardId: string): Promise<string[] | null> {
    const worktree = join(this.d.worktreesDir, project, worktreeFolder(cardId));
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

  private transcript(card: Card, fang: string, singleRepo: boolean): string {
    const entries = this.d.sessions.recentMessages(fang, TRANSCRIPT_ENTRIES).map((m) => entry(m));
    return maskSecrets(
      [
        `# ${displayCardRef(card.id, singleRepo)} transcript (last ${TRANSCRIPT_ENTRIES} entries, masked)`,
        ...entries,
      ].join("\n\n"),
    );
  }

  /**
   * The session start limiter (HEART-167): the machine's counts, the spend rate of sessions that are not fangs and
   * the spend alarm's pause (HEART-168), and the sessions of this project waiting to start; empty when nothing waits
   * anywhere, nothing is paused and no spend was read yet.
   */
  private startsSection(project: string): string {
    const limiter = limiterOf(this.d.sessions);
    if (!limiter) return "";
    const view = limiter.view();
    if (view.queue.length === 0 && !view.pause && !view.spend) return "";
    return ["## Session starts", ...startLimiterLines(view, this.d.now(), (q) => q.project === project)].join(
      "\n",
    );
  }

  private save(file: string, text: string): void {
    writeFileSync(file, `${text}\n`, { mode: 0o600 });
  }
}

/** The queue's slots and held files, under a heading; empty when the heart gives none. */
function queueSection(lines: string[]): string {
  return lines.length === 0 ? "" : ["## Queue", ...lines].join("\n");
}

/** A file the board writes and may remove: the cards file or a card's transcript. */
function isBoardFile(name: string): boolean {
  return name === CARDS_FILE || name.endsWith(".transcript.md");
}

/** A running card's transcript file: its id in a filesystem-safe form (`web-12.transcript.md` for `web#12`). */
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

/** The project's fixed prompt prefix by role (HEART-179), or nothing before its first measured session. */
export function promptSection(lines: string[]): string {
  if (lines.length === 0) return "";
  return [
    "Fixed prompt by role (last 7 days, approximate tokens of what boros controls, with the heaviest parts):",
    ...lines,
  ].join("\n");
}
