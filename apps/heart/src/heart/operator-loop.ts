import type { Card, Project, RuntimeId } from "@boros/shared";
import { Git } from "../git";
import { ciFailure } from "../github/ci-log";
import type { Heart } from "../heart";
import { OPERATOR_WAKE_CONSUMER } from "../operator";
import { BlockedRetry, failureKind } from "../operator/blocked-retry";
import { OperatorBudget, type QuotaUse } from "../operator/budget";
import { findCardBranch } from "../pipeline/recovery";
import { ReviewLedger, type TrackedFinding } from "../pipeline/review";
import { SavedPullRequest } from "../pipeline/runner/support";
import { resolveCell } from "../routing/resolve";
import { irreversibleStep, TRIAGE_CONSUMER, triageRows } from "./blocked-triage";
import { quietNote } from "./card-changes";
import { registerHeartModule } from "./registry";
import { isHeartCard } from "./support";

/** The note of a diagnosis that sent its card back to Ready (`operator/blocked-retry.ts`), the one the log narrates. */
const RETRIED_NOTE = /: the operator diagnosed it and retried it on its branch /;

/** One review finding as the diagnosis reads it: everything the review recorded, nothing summed up. */
function findingText(f: TrackedFinding): string {
  const where = f.file ? ` ${f.file}${f.line ? `:${f.line}` : ""}:` : "";
  return [
    `F${f.id} [${f.state}]${where} ${f.summary}`,
    f.rule ? `  Rule: ${f.rule}` : null,
    f.evidence ? `  Evidence: ${f.evidence}` : null,
    f.why ? `  Answer: ${f.why}` : null,
  ]
    .filter((line) => line !== null)
    .join("\n");
}

/** The card's saved pull request (the runner's `pr:` record), or null when none was opened or it does not hold. */
function savedPullRequest(heart: Heart, project: string, card: string): SavedPullRequest | null {
  const raw = heart.d.db.kvGet(`pr:${project}/${card}`);
  if (!raw) return null;
  try {
    const saved = SavedPullRequest.safeParse(JSON.parse(raw));
    return saved.success ? saved.data : null;
  } catch (e) {
    heart.d.log?.warn(`the saved pull request of ${project}/${card} is unreadable: ${String(e)}`);
    return null;
  }
}

function branchOf(heart: Heart, project: string, card: string): string | null {
  return savedPullRequest(heart, project, card)?.branch || heart.d.db.kvGet(`branch:${project}/${card}`);
}

/** The highest known use of a window across runtimes; null when none of them read it. */
function highest(uses: readonly (number | null)[]): number | null {
  const known = uses.filter((u) => u !== null);
  return known.length > 0 ? Math.max(...known) : null;
}

/**
 * The quota the operator may spend on now: every runtime its turn may run on. That is the AI a session start picks
 * (sessions/manager.ts cellFor: one not installed here, cooling down or resting is passed over) and each later link of
 * the `operator` row that is usable now, since a turn its runtime's quota refuses is sent again on the next usable link
 * at once (SessionManager's quota failover), whatever that link's use. Each window is the highest use among them, so a
 * warning never wakes the operator while any runtime it could fail over to is past the guard. Null when no AI plays
 * the role or nothing was read.
 */
function operatorQuota(heart: Heart): QuotaUse {
  const cooldowns = heart.sessions.cooldowns;
  const isolated = heart.d.isolated ?? (() => true);
  const cell = resolveCell(heart.d.settings.get(), "operator", null, {
    isolated,
    installed: (r) => heart.d.adapters[r] !== undefined,
    cooling: (e) => cooldowns.cooling(e.id),
    restingUntil: (e) => cooldowns.until(e.id),
  });
  const runtimes = new Set<RuntimeId>();
  for (const link of cell.chain) {
    if (!link.runtime) continue;
    const usable = link.state === "picked" || (link.state === "fallback" && link.rules.length === 0);
    if (usable && isolated(link.runtime)) runtimes.add(link.runtime);
  }
  // No usable AI for the role: its sessions cannot start either, so there is no window to guard.
  if (runtimes.size === 0) return null;
  const uses = [...runtimes].map((r) => heart.usage.get(r));
  return {
    session: { usedPct: highest(uses.map((u) => u.session.usedPct)) },
    weekly: { usedPct: highest(uses.map((u) => u.weekly.usedPct)) },
  };
}

/**
 * Whether blocked-card triage (ADR 0093) still owes the card's last stop its decision or its action: a row not done, or
 * a move to Blocked its consumer has not read yet.
 */
function triaging(heart: Heart, project: string, card: string): boolean {
  if (!heart.eventConsumers.has(TRIAGE_CONSUMER)) return false;
  if (triageRows(heart, project, card).some((r) => r.step !== "done")) return true;
  const last = heart.events.lastStatusChange(project, card);
  return last?.to === "blocked" && last.seq > heart.eventConsumers.cursor(TRIAGE_CONSUMER);
}

/**
 * The operator's budget and its blocked-card diagnosis in the running heart (boros#1455). The budget is handed to the
 * operator, whose wake-up admits each incident through it; the tick drains its queue (`operator.drain`) and reads each
 * project's cards for the escalation ladder through `diagnosedCards`, so a blocked card the diagnosis owns is diagnosed
 * and retried before the ladder can rewrite it.
 */
export class HeartOperatorLoop {
  /** The operator's turn and token budgets and its quota guard. */
  operatorBudget!: OperatorBudget;
  /** The operator's diagnosis of blocked cards, before the ladder's rewrite rung. */
  blockedRetry!: BlockedRetry;

  /**
   * A project's cards for the ladder's pass, after the operator diagnosed the blocked ones it owns: a card it retried
   * is Ready in what the ladder reads, and one whose diagnosis failed is still blocked there, for the rewrite rung. A
   * card whose diagnosis is still to come (triage first, the budget's room) is left out, so the ladder never rewrites
   * it first; while the operator is stopped (disabled, the kill switch, an open breaker) the ladder reads every card.
   */
  async diagnosedCards(this: Heart, project: Project): Promise<Card[]> {
    const cards = await this.cards(project);
    if (!cards.some((c) => c.status === "blocked")) return cards;
    const outcomes = await this.blockedRetry.pass(project, cards);
    const fresh = outcomes.some((o) => o.outcome === "retried") ? await this.cards(project) : cards;
    const waiting = new Set(outcomes.filter((o) => o.outcome === "waiting").map((o) => o.card));
    return waiting.size === 0 ? fresh : fresh.filter((c) => !waiting.has(c.id));
  }
}

declare module "./registry" {
  interface HeartMethods extends HeartOperatorLoop {}
}

registerHeartModule(HeartOperatorLoop, {
  init: (heart) => {
    const db = heart.d.db;
    const kv = {
      get: (key: string) => db.kvGet(key),
      set: (key: string, value: string) => db.kvSet(key, value),
    };
    const warn = (line: string) => heart.d.log?.warn(line);
    heart.operatorBudget = new OperatorBudget({
      kv,
      now: heart.now,
      settings: () => heart.d.settings.get().feast.operator,
      quota: () => operatorQuota(heart),
      warn,
    });
    heart.operator.useBudget(heart.operatorBudget);
    // An incident's opening wakes the operator (HEART-130).
    heart.eventConsumers.register(OPERATOR_WAKE_CONSUMER, (event) =>
      event.kind === "incident.changed" ? heart.operator.wake(event) : undefined,
    );
    heart.blockedRetry = new BlockedRetry({
      kv,
      now: heart.now,
      brain: heart.d.paths.brain,
      recovery: (project, card) => heart.recovery.get(project, card),
      rescueUsed: (project, card) => heart.recovery.rescueUsed(project, card),
      // A claimed automatic retry still being prepared (startDueRetries) is pending too: its card is still blocked.
      running: (project, card) =>
        heart.running.has(`${project}/${card}`) || heart.retryPreparing(project, card),
      heartCard: isHeartCard,
      triaging: (project, card) => triaging(heart, project, card),
      hold: (project) => heart.operator.holdOf(project),
      // A diagnosis is never flow-stopping: the quota guard holds it like a warning.
      budget: () => heart.operatorBudget.hold({ severity: "warning" }),
      irreversible: irreversibleStep,
      current: async (project, card) => (await heart.cards(project)).find((c) => c.id === card) ?? null,
      findings: async (project, card) => {
        const pr = savedPullRequest(heart, project.slug, card.id);
        if (!pr) return null;
        const findings = new ReviewLedger(db).list({ project: project.slug, card: card.id, pr: pr.number });
        return findings.length > 0 ? findings.map(findingText).join("\n\n") : null;
      },
      ci: async (project, card) => {
        const branch = branchOf(heart, project.slug, card.id);
        const read = heart.inspectorContext(project.slug).ciJobs;
        if (!branch || !read) return null;
        try {
          const failure = ciFailure(await read(project.slug, { kind: "branch", card, branch }));
          return `${failure.summary}\n\n${failure.details}`;
        } catch (e) {
          warn(`operator: the CI log of ${project.slug}/${card.id} could not be read: ${failureKind(e)}`);
          return null;
        }
      },
      diff: async (project, card) => {
        const repo = project.repos.find((r) => r.name === card.repo);
        const branch = branchOf(heart, project.slug, card.id);
        if (!repo || !branch) return null;
        const git = new Git(repo.path);
        const base = await git.defaultBranch();
        for (const from of [`origin/${base}`, base]) {
          const diff = await git.tryRun("diff", "--no-color", "--no-ext-diff", `${from}...${branch}`);
          if (diff.ok) return diff.out;
        }
        return null;
      },
      diagnose: async (spec) => {
        const project = heart.projects.get(spec.project);
        const [main, ...others] = project.repos;
        if (!main) throw new Error(`project ${spec.project} has no repository`);
        // A read-only session (a judge's kind: no action tools), routed by the `operator` row of the matrix.
        const session = heart.sessions.start({
          id: spec.id,
          project: spec.project,
          kind: "judge",
          role: "operator",
          risk: null,
          title: spec.title,
          cardId: null,
          cwd: main.path,
          level: "investigator",
          instructions: spec.instructions,
          readDirs: others.map((r) => r.path),
          skillDirs: [],
          allowWebSearch: false,
        });
        try {
          const turn = await heart.sessions.send(session.id, spec.text, "heart");
          if (turn.quota)
            return { text: "its runtime's quota refused the turn", isError: true, tokens: turn.tokens };
          return { text: turn.text, isError: turn.isError, tokens: turn.tokens };
        } finally {
          heart.sessions.end(session.id);
        }
      },
      charge: (tokens, turns) => heart.operatorBudget.charge(tokens, turns),
      // As the ladder's rewrite rung retries a card (ADR 0069): on its branch, its recovery kept, so a second stop for
      // the same situation still counts and goes to the rewrite rung. Audited as retry_card (ADR 0026): the digest
      // lists it and undo cancels the card.
      // Prepared as runner.prepareRetry prepares a retry on its branch, but its record is written only after the last
      // check: prepareRetry saves the retry record before it returns, and a retry the user made while the comment was
      // on its way would be overwritten by an instruction that is then dropped.
      retry: async (project, card, instruction, record, recheck) => {
        const repo = project.repos.find((r) => r.name === card.repo);
        if (!repo) throw new Error(`card ${card.id} targets unknown repo "${card.repo}"`);
        const git = new Git(repo.path);
        if ((await git.tryRun("remote", "get-url", "origin")).ok)
          await git.tryRun("fetch", "--prune", "origin");
        const branch = heart.runner.branchOf(project.slug, card);
        const found = (await findCardBranch(git, branch)).ref !== null;
        const blocked = record?.reason ?? heart.runner.blockedWhy(project.slug, card.id);
        const early = await recheck();
        if (early) return early;
        const where = found
          ? `It continues on branch \`${branch}\`, keeping its work.`
          : `Branch \`${branch}\` no longer exists: it starts again from the default branch.`;
        await heart.backend.comment(
          project,
          card,
          `### boros retries this card\n\n${instruction}\n\n${where}\n\n**It was blocked because:** ${record ? `(\`${record.cause}\`) ` : ""}${blocked}`,
        );
        // The comment is slow: a cancel, a user's retry or an operator stop meanwhile wins (as startDueRetries). No
        // await comes between this check and the retry record.
        const refused = await recheck();
        if (refused) return refused;
        heart.runner.saveRetry(project.slug, card.id, {
          reason: instruction,
          blocked,
          found,
          branch,
          ...(record ? { cause: record.cause } : {}),
        });
        await heart.setCardStatus(project, card, "ready");
        heart.audit(
          project.slug,
          card.id,
          "retry_card",
          `retry ${card.id} on its branch with the operator's diagnosis of its \`${record ? record.cause : "unrecorded"}\` stop`,
          card,
        );
        return null;
      },
      // The retry is narrated as the card's move out of Blocked: the head hears it with its next turn, the chat gets
      // no message (boros#1600). Anything else (a failed diagnosis leaves the card blocked, and no event says so)
      // stays a chat message.
      note: (project, text) =>
        RETRIED_NOTE.test(text) ? quietNote(heart, project, text) : heart.noteForHead(project, text),
      warn,
    });
  },
});
