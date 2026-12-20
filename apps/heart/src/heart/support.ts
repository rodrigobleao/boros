import { realpathSync } from "node:fs";
import { join } from "node:path";
import {
  type CardStatus,
  type Command,
  commandLine,
  type DoctorResult,
  type HeartAction,
  type OperatorAction,
  type RuntimeId,
} from "@boros/shared";
import { z } from "zod";
import type { CardsBackend } from "../core/backend";
import type { Db } from "../db/database";
import type { QuotaWindow } from "../feast/usage";
import type { BorosPaths } from "../paths";
import type { LockfileExec } from "../pipeline/recovery";
import type { ReleaseHost } from "../release/host";
import type { RuntimeAdapter, SessionSupervisor } from "../runtimes/types";
import type { LoadSignals } from "../scheduler/parallel";
import {
  type ActionCards,
  type BacklogNewCard,
  type CardChanges,
  type HeadAction,
  namedCards,
  parseActions,
  type ReadyNewCard,
} from "../sessions/protocol";
import type { SettingsStore } from "../settings/store";
import type { UpdaterDeps } from "../update/updater";
/** Where the heart reports what failed without anyone watching (the daemon's log). */
export interface HeartLog {
  warn(msg: string): void;
}

export interface HeartDeps {
  paths: BorosPaths;
  /** The daemon's log; absent, failures are only told to the user and the head. */
  log?: HeartLog;
  db: Db;
  settings: SettingsStore;
  backend: CardsBackend;
  adapters: Partial<Record<RuntimeId, RuntimeAdapter>>;
  /**
   * Runs agent sessions outside the heart (ADR 0058), so a restart never stops them. Absent (tests, demo), sessions run
   * in the heart's process and end with it.
   */
  supervisor?: SessionSupervisor;
  /**
   * How long, after a restart, a card's fang that outlived the heart may take to finish its turn before it is
   * stopped and the card runs again (default 30 minutes).
   */
  drainTurnMs?: number;
  /** GitHub access for provisioning new projects (hatch). Absent in tests. */
  github?: () => Promise<import("../github/github").GitHub>;
  /** Runtimes that passed `boros doctor`'s isolation test. */
  isolated?: (runtime: RuntimeId) => boolean;
  /**
   * Runs `boros doctor` and the runtimes' isolation test for run_doctor (HEART-157). Absent, the heart runs the real
   * checks (tests replace them: the isolation test spends tokens).
   */
  doctor?: () => Promise<DoctorResult>;
  signals?: () => LoadSignals;
  now?: () => Date;
  /** Clone URL of a GitHub repository (tests point it to local folders). */
  referenceUrl?: (github: string) => string;
  /** Extra wait after a runtime's quota resets before a paused card continues (tests set 0). */
  quotaMarginMs?: number;
  /** How boros restarts, proves and installs a new version of itself (tests replace them). */
  update?: Partial<
    Pick<
      UpdaterDeps,
      | "restart"
      | "smoke"
      | "install"
      | "build"
      | "checkEveryMs"
      | "settleEveryMs"
      | "service"
      | "relaunch"
      | "relaunchGraceMs"
    >
  >;
  /** How often to look at CI while waiting to merge (tests shorten it). */
  checksPollMs?: number;
  /** Approval requests arriving within this time are told in one notification (FIX-57; tests shorten it). */
  approvalBatchMs?: number;
  /** How long a merge queue batch's combined commit may show no CI before it counts as not run (#558). */
  queueNoneGraceMs?: number;
  /** false: the merge queue never tests cards together, each merges on its own CI (heart tests without CI on refs). */
  combinedCi?: boolean;
  /** How often the tick looks at default branches and open CI incidents (FIX-97); tests set 0. */
  ciProbeMs?: number;
  /**
   * boros's own releases (ADR 0042). The host defaults to GitHub when `github` is given; without a host, boros cuts no
   * release. Tests shorten the waits.
   */
  release?: { host?: ReleaseHost; checksTimeoutMs?: number; retryMs?: number };
  /** Tokens a research session may spend (ADR 0025); tests lower it. */
  researchTokenCap?: number;
  /** Runs the package manager that regenerates a conflicted lockfile (FIX-87); tests use a fake. */
  lockfileExec?: LockfileExec;
  /**
   * Folders where agent runtimes keep one temporary folder per working directory (`<root>/<cwd with every
   * non-alphanumeric character as "-">`): removed when a card ends, and watched for free space. Default: the Claude
   * runtime's `/tmp/claude-<uid>`.
   */
  agentTempDirs?: string[];
  /** How often the janitor sweeps boros's folders (principle 9); default every hour. */
  janitorEveryMs?: number;
  /**
   * How boros tells whether the internet answers (FIX-77), and how often it asks while offline. Absent, the network
   * always counts as up: a lost connection is reported as any machine problem.
   */
  connectivity?: { probe: () => Promise<boolean>; probeEveryMs?: number };
}

export const JANITOR_EVERY_MS = 60 * 60 * 1000;
/** How long a fang that outlived a restart may take to finish its turn (ADR 0058). */
export const DRAIN_TURN_MS = 30 * 60 * 1000;

/** Set once a project's cards were listed in full, so an empty cache of it means it has none. */
export const listedKey = (project: string): string => `cards-listed:${project}`;
/** kv key of the cards a restart interrupted, which the tick starts again (FIX-65). */
export const RESUME_KEY = "restart.resume";

/** A machine.problem notification for one error code is sent at most once in this window. */
export const MACHINE_PROBLEM_EVERY_MS = 60 * 60 * 1000;

/** Where the agent runtimes keep their per-working-directory temporary folders. */
export function defaultAgentTempDirs(): string[] {
  let tmp = "/tmp";
  try {
    tmp = realpathSync("/tmp");
  } catch {
    // No /tmp to resolve (an unusual machine): the literal path is what the runtime would use too.
  }
  return [join(tmp, `claude-${process.getuid?.() ?? 0}`)];
}

/** A head chat outside lick all whose judge waits for quota. */
export interface JudgeWait {
  project: string;
  runtime: string;
  window: QuotaWindow;
  wake: () => void;
}

/** A research session under way, and its wait while the runtime refuses it for quota. */
export interface ResearchRun {
  project: string;
  /** Null for a head chat's interview question. */
  cardId: string | null;
  /** Its card was cancelled: it never waits for quota again. */
  cancelled: boolean;
  /** A refusal left unanswered because of that: nothing was researched, so nothing is decided. */
  abandoned: boolean;
  pause: { runtime: RuntimeId | null; window: QuotaWindow; wake: () => void } | null;
}

export interface PendingHeadAction {
  project: string | null;
  /** The chat whose head sent it: its result, rejection or confirmation shows there. */
  sessionId: string | null;
  action: HeadAction;
  /** An adoption needs a tap in the chat; the rest needs Face ID / Touch ID. */
  confirm: "tap" | "biometric";
  /** What the user is asked to confirm. */
  summary: string;
}

export type PendingAction = { id: string } & (
  | PendingHeadAction
  | {
      project: string;
      /** The fang that asked. */
      sessionId: string | null;
      confirm: "biometric";
      summary: string;
      action: { action: "write_request"; request: import("@boros/shared").WriteRequest };
    }
  | {
      project: string;
      sessionId: string | null;
      confirm: "tap";
      summary: string;
      action: {
        action: "widen_scope";
        request: { card: string; paths: string[]; question: string };
      };
    }
);

/** What update_card may change on a backlog card; the rest is decided when it is promoted (ADR 0020). */
export const BACKLOG_CHANGES: ReadonlySet<string> = new Set<keyof CardChanges>([
  "title",
  "description",
  "descriptionAppend",
  "acceptance",
  "dependsOn",
  "lane",
  "version",
  "priority",
  "rank",
  "priorityCritical",
]);

/** One `boros-action` block of a head's message: its action, or why it was refused. */
export type HeadBlock = { action: HeadAction } | { name: string; refused: string; cards: ActionCards };

/**
 * The order a message's blocks run in. Cancelling is what loses work, so it runs once everything it may depend on had
 * its turn; commands come after it, so they act on the board the message leaves behind.
 */
export function inRunOrder(blocks: HeadBlock[]): HeadBlock[] {
  const rank = (b: HeadBlock): number => {
    if (!("action" in b)) return 0;
    if (b.action.action === "run_command") return 2;
    return b.action.action === "cancel_card" ? 1 : 0;
  };
  return [...blocks].sort((a, b) => rank(a) - rank(b));
}

/** An action of a message that did not happen, and why. */
export interface FailedAction {
  name: string;
  why: string;
  cards: ActionCards;
}

/** How a rejection names an action and, for cards, the ids it concerns. */
export function actionName(action: string, ids: string[]): string {
  return ids.length > 0 ? `Action ${action} (${ids.join(", ")})` : `Action ${action}`;
}

/** The parts of a refused block worth naming; anything unexpected in them is ignored. */
export const RefusedBlock = z.object({
  action: z.string().max(40).catch("unknown"),
  card: z.string().max(40).optional().catch(undefined),
  cards: z.array(z.object({ id: z.string().max(40).optional() }).catch({})).catch([]),
});

/** Why one block was refused, naming its action and the offending cards as far as the block can be read. */
export function refusedBlock(block: string, error: string): HeadBlock {
  const body = block.replace(/^```boros-action\s*\n|\n```$/g, "");
  // Escaped line breaks would otherwise glue themselves to a card id.
  const names = namedCards(body.replace(/\\[nrt]/g, " "));
  const refused = (action: string, ids: string[], all: string[] = ids): HeadBlock => ({
    name: actionName(action, ids),
    refused: error,
    cards: { changes: all, names },
  });
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    // Not JSON (the error says so): pick the names out of the text.
    const action = /"action"\s*:\s*"(\w{1,40})"/.exec(body)?.[1] ?? "unknown";
    const ids = [...body.matchAll(/"(?:id|card)"\s*:\s*"([\w?-]{1,40})"/g)].map((m) => m[1] ?? "");
    return refused(action, ids);
  }
  const read = RefusedBlock.safeParse(json);
  if (!read.success) return { name: "Action", refused: error, cards: { changes: [], names } };
  const { action, card, cards } = read.data;
  const faulty = new Set([...error.matchAll(/\bcards\.(\d+)/g)].map((m) => Number(m[1])));
  const known = (ids: Array<string | undefined>): string[] => ids.filter((id) => id !== undefined);
  return refused(
    action,
    known([card, ...cards.filter((_, i) => faulty.size === 0 || faulty.has(i)).map((c) => c.id)]),
    // The whole block is refused: none of its cards is created or changed.
    known([card, ...cards.map((c) => c.id)]),
  );
}

/** `parseActions` one block at a time, in the message's order, so that each rejection can say what it refused. */
export function readActions(text: string): HeadBlock[] {
  return (text.match(/```boros-action\s*\n[\s\S]*?\n```/g) ?? []).flatMap((block) => {
    const { actions, errors } = parseActions(block);
    return [...actions.map((action) => ({ action })), ...errors.map((error) => refusedBlock(block, error))];
  });
}

/** One line the user reads before confirming a head action. */
export function describeAction(action: HeadAction): string {
  switch (action.action) {
    case "run_command":
      return `Run \`${commandLine(action)}\``;
    case "reply_fang":
      return `Answer ${action.card}'s fang: "${action.text}"`;
    case "reply_reviewer":
      return `Answer ${action.card}'s reviewer: "${action.text}"`;
    case "cancel_card":
      return `Cancel ${action.card}: ${action.reason}`;
    case "keep_card":
      return `Keep ${action.card} in the backlog: ${action.reason}`;
    case "close_card":
      return `Close ${action.card} as done (already in ${action.commit}): ${action.reason}`;
    case "retry_card": {
      const told = action.instruction ? ` (instruction: ${action.instruction})` : "";
      return action.from === "scratch"
        ? `Restart ${action.card} from scratch, closing its pull request: ${action.reason}${told}`
        : `Retry ${action.card} from its existing branch: ${action.reason}${told}`;
    }
    case "update_card": {
      const c = action.changes;
      const parts = [
        c.title !== undefined ? `title "${c.title}"` : "",
        c.description !== undefined ? `description: ${c.description}` : "",
        c.descriptionAppend !== undefined ? `descriptionAppend: ${c.descriptionAppend}` : "",
        c.tokenBudget !== undefined ? `budget ${c.tokenBudget.toLocaleString("en")} tokens` : "",
        c.dependsOn ? `depends on ${c.dependsOn.join(", ") || "nothing"}` : "",
        c.consumes ? `consumes ${c.consumes.join(", ") || "nothing"}` : "",
        c.produces ? `produces ${c.produces.join(", ") || "nothing"}` : "",
        c.writeScope ? `write scope ${c.writeScope.join(", ")}` : "",
        c.acceptance ? `acceptance criteria:\n${c.acceptance.map((a) => `  - ${a}`).join("\n")}` : "",
        c.lane ? `lane ${c.lane}` : "",
        c.version !== undefined ? `version ${c.version}` : "",
        c.priority !== undefined ? `priority ${c.priority}` : "",
        c.rank !== undefined ? (c.rank === null ? "no rank" : `rank ${c.rank}`) : "",
        c.priorityCritical !== undefined ? `priority ${c.priorityCritical ? "critical" : "normal"}` : "",
      ].filter(Boolean);
      return `Update ${action.card} (${action.reason}): ${parts.join("; ")}`;
    }
    case "promote_card": {
      const f = action.fields;
      return [
        `Promote ${action.card} from the backlog to Ready: risk ${f.risk}`,
        `budget ${f.tokenBudget.toLocaleString("en")} tokens`,
        `write scope ${f.writeScope.join(", ")}`,
        f.priority ? `priority ${f.priority}${f.rank ? ` · rank ${f.rank}` : ""}` : "",
        f.dependsOn?.length ? `depends on ${f.dependsOn.join(", ")}` : "",
        `acceptance criteria:\n${f.acceptance.map((a) => `  - ${a}`).join("\n")}`,
      ]
        .filter(Boolean)
        .join("; ");
    }
    case "set_priority":
      return `Set priorities (${action.reason}): ${action.cards
        .map(
          (c) =>
            `${c.card} ${c.priority}${c.rank ? ` · rank ${c.rank}` : c.rank === null ? " · no rank" : ""}`,
        )
        .join(", ")}`;
    case "release":
      return `Release ${action.version}`;
    case "start_rescue":
      return `Start a rescue: ${action.goal}`;
    case "adopt_items":
      return `Adopt ${action.items.join(", ")} from the prey${action.repo ? ` in ${action.repo}` : ""}: the heart copies them unchanged in one pull request (review and CI, no fang)`;
    case "create_project":
      return `Create project ${action.slug}`;
    case "register_project":
      return `Adopt project ${action.slug}`;
    case "create_cards": {
      const where = action.project ? ` in ${action.project}` : "";
      return [`Create ${action.cards.length} card(s)${where}:`, ...action.cards.map(describeNewCard)].join(
        "\n",
      );
    }
    case "analyze":
      return `Analyze: run the ${action.type} analysis in its own chat`;
    case "fetch_reference":
      return `Fetch ${action.github}@${action.ref}`;
    case "create_spec":
      return `Write the spec "${action.specs[0]?.title ?? ""}" in ${action.specs.map((s) => s.repo ?? "the project's repository").join(", ")}: one docs pull request per repository and one card per phase`;
    case "eat":
    case "bask":
    case "resume_quota":
    case "pause_interviews":
    case "resume_interviews":
    case "bite":
    case "skip_interview":
    case "requeue_interview":
      return describeOperatorAction(action);
    case "restart_heart":
    case "update_heart":
    case "run_doctor":
    case "set_setting":
      return describeHeartAction(action);
    case "remember":
    case "update":
    case "forget":
      return describeMemoryAction(action);
  }
}

/** A memory action in one line: the undo log keeps it as the entry's summary. */
export function describeMemoryAction(
  action: Extract<HeadAction, { action: "remember" | "update" | "forget" }>,
): string {
  switch (action.action) {
    case "remember":
      return `Remember ${action.name}: ${action.description}`;
    case "update":
      return `Update the memory item ${action.name}${action.description ? `: ${action.description}` : ""}`;
    case "forget":
      return `Forget ${action.name}`;
  }
}

/** A heart action (HEART-157) in one line, with its reason: the undo log keeps it as the entry's summary. */
export function describeHeartAction(action: HeartAction): string {
  switch (action.action) {
    case "restart_heart":
      return `Restart the heart: ${action.reason}`;
    case "update_heart":
      return `Update the heart to the newest release: ${action.reason}`;
    case "run_doctor":
      return `Run boros doctor and the isolation test: ${action.reason}`;
    case "set_setting":
      return `Set ${action.path} to ${JSON.stringify(action.value)}: ${action.reason}`;
  }
}

/** An operator action (HEART-77) in one line, with its reason: the undo log keeps it as the entry's summary. */
export function describeOperatorAction(action: OperatorAction): string {
  const where = action.project ? ` ${action.project}` : "";
  switch (action.action) {
    case "eat":
      return `Eat${where}: ${action.reason}`;
    case "bask":
      return `Bask${where}: ${action.reason}`;
    case "resume_quota":
      return `Resume${where}'s quota pauses: ${action.reason}`;
    case "pause_interviews":
      return `Pause${where}'s lick all interviews: ${action.reason}`;
    case "resume_interviews":
      return `Resume${where}'s lick all interviews: ${action.reason}`;
    case "bite":
      return `Bite ${action.card}: ${action.reason}`;
    case "skip_interview":
      return `Skip ${action.card}'s interview: ${action.reason}`;
    case "requeue_interview":
      return `Requeue ${action.card}'s interview: ${action.reason}`;
  }
}

/** One card of a create_cards, with what the user approves by confirming it. */
export function describeNewCard(c: BacklogNewCard | ReadyNewCard): string {
  if ("backlog" in c) return `${c.id} "${c.title}": ${c.backlog} backlog; ${c.description}`;
  return [
    `${c.id} "${c.title}": risk ${c.risk}`,
    `budget ${c.tokenBudget.toLocaleString("en")} tokens`,
    `write scope ${c.writeScope.join(", ")}`,
    `depends on ${c.dependsOn.join(", ") || "nothing"}`,
    `acceptance criteria:\n${c.acceptance.map((a) => `  - ${a}`).join("\n")}`,
  ].join("; ");
}

export const BOROS_HEAD_TITLE = "Boros Head";
/** Statuses a digest lists as failures (blocked) or parked cards. */
export const DIGEST_STUCK: CardStatus[] = ["blocked", "needs_decision", "awaiting_approval"];

/** Where a head's audited actions can be undone, appended to what it is told. */
export function auditNote(ids: string[]): string {
  return ids.length === 0 ? "" : ` The user audits it in the digest and may undo it (${ids.join(", ")}).`;
}

/** The undo log entries an `auditNote` in a session's message names (a grooming run's actions, boros#1190). */
export function auditedIds(text: string): string[] {
  const note = /The user audits it in the digest and may undo it \(([^)]*)\)/g;
  const ids: string[] = [];
  for (const m of text.matchAll(note))
    for (const id of (m[1] ?? "").split(",").map((x) => x.trim()))
      if (/^U-\d+$/.test(id) && !ids.includes(id)) ids.push(id);
  return ids;
}

/** Rescue sessions are recorded as cards, but the scheduler never runs them (ADR 0014). */
export const RESCUE = /^RESCUE-\d+$/;
/** Adoptions done by the heart itself (ADR 0016), likewise never scheduled. */
export const ADOPT = /^ADOPT-\d+$/;
/** The periodic lessons pull requests (FIX-64), likewise run by the heart. */
export const LESSONS = /^LESSONS-\d+$/;
/** Cards the heart runs itself, never a fang. */
export const HEART_CARD = /^(RESCUE|ADOPT|LESSONS)-\d+$/;

/** A card by the ids it has had: its id, and the old id that is its alias once the card is read by issue reference. */
type CardIds = { id: string; alias?: string | undefined };

/** Whether the card's id or its alias matches (ADR 0035: `RESCUE-3` becomes the alias of `boros#12`). */
function idMatches(re: RegExp, card: CardIds): boolean {
  return re.test(card.id) || (card.alias !== undefined && re.test(card.alias));
}
export const isRescueCard = (card: CardIds): boolean => idMatches(RESCUE, card);
export const isAdoptCard = (card: CardIds): boolean => idMatches(ADOPT, card);
export const isLessonsCard = (card: CardIds): boolean => idMatches(LESSONS, card);
/** A card the heart runs itself, by its id or its alias. */
export const isHeartCard = (card: CardIds): boolean => idMatches(HEART_CARD, card);

/** Statuses of a card that reaches its end without anyone acting: it may track a blocking bug. */
export const RUNS_BY_ITSELF: ReadonlySet<CardStatus> = new Set<CardStatus>([
  "ready",
  "in_progress",
  "review",
  "needs_decision",
  "awaiting_approval",
  "merging",
]);

/** What the user may edit, by the card's status. */
export const EDITABLE = {
  backlog: ["title", "description", "lane", "priority", "rank"],
  ready: ["title", "description", "tokenBudget", "priority", "rank", "priorityCritical"],
} as const;

/** Rounds of questions the judge answers in a row for an autonomous chat before one waits for the user. */
export const AUTONOMOUS_ROUNDS = 8;

/** The commands the heart runs: the shared ones, `lick all` / `lick stop` (ADR 0030) and `resume`. */
export type HeartCommand = Command | "lick" | "resume";
