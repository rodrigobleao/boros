import { homedir } from "node:os";
import {
  BOROS_SLUG,
  Card,
  cardPriority,
  type DoctorResult,
  displayCardRefs,
  EditCardRequest,
  fileSafeCardRef,
  type HeartAction,
  type HeartUpdateResult,
  isIssueCardId,
  lockedSetting,
  needsRestart,
  type Project,
  type SettingResult,
  type Settings,
  type UndoEntry,
  withPriorityChange,
} from "@boros/shared";
import { z } from "zod";
import { expectedHomeId, heartDoctor, homeChecks, stateVolumeChecks } from "../cli/doctor";
import { plistPath } from "../cli/install";
import { type IsolatedRuntime, runIsolationTest } from "../cli/isolation";
import { undoAction } from "../digest/undo";
import { Git } from "../git";
import type { Heart } from "../heart";
import { type GroomingPass, guardGrooming, splitForGrooming } from "../loops/grooming-guard";
import { runMemoryAction, undoMemoryAction } from "../memory/actions";
import { type Candidate, type Match, ProblemMatcher } from "../pipeline/duplicates";
import { PREY_SLUG } from "../projects";
import { replicaChecks, replicaDir } from "../replica/replica";
import { resolveScopeIds } from "../scheduler/implied-scope";
import { isLongTerm } from "../scheduler/promotion";
import { effectiveRisk } from "../scheduler/risk";
import { refuseOverCap } from "../scheduler/scope-cap";
import {
  type BacklogNewCard,
  type HeadAction,
  type ReadyNewCard,
  resolveCardRefs,
} from "../sessions/protocol";
import { impliedScopeOf } from "./card-changes";
import { selfConsumptionHold } from "./commands";
import { singleRepoProject } from "./heads";
import { auditNote, BACKLOG_CHANGES, describeAction, describeHeartAction, describeNewCard } from "./support";

/** When the last restart_heart was asked for (ISO time), kept across the restart it asks for (HEART-157). */
export const LAST_RESTART_KEY = "operator.lastRestart";
/** The restart a heart action asked for, told in the chat that asked once the next heart is up (HEART-157). */
export const HEART_RESTART_KEY = "operator.pendingRestart";

/** What the restarted heart tells the chat that asked for its restart. */
export const PendingRestart = z.object({
  kind: z.enum(["restart", "update"]),
  project: z.string().nullable(),
  chat: z.string().nullable(),
  undo: z.string(),
  at: z.string(),
  /** The version the update restarts on; null for a plain restart. */
  release: z.string().nullable().default(null),
});
export type PendingRestart = z.infer<typeof PendingRestart>;

/** How long a restart_heart waits before restarting, so its result reaches the head's turn first. */
export const RESTART_DELAY_MS = 1_000;

/** A heart action's result as the head reads it: one line, then the structured result as JSON. */
function withResult(line: string, result: unknown): string {
  return `${line}\n\n\`\`\`json\n${JSON.stringify(result, null, 2)}\n\`\`\``;
}

/** The value at a dotted path of the settings; undefined when there is none. */
function settingAt(settings: Settings, path: string): unknown {
  let value: unknown = settings;
  for (const part of path.split(".")) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

/**
 * A new card naming other new cards by their issue references (boros#850): `ids` maps each provisional id the heart
 * gave a card of the action to its issue reference, in dependencies, in the title, description and criteria, and in
 * the write scope, where a path names it as a file may (`brain/changelog.d/boros-12.md` for `boros#12`; FIX-258).
 */
export function withFinalRefs(card: Card, ids: ReadonlyMap<string, string>): Card {
  if (ids.size === 0) return card;
  const names = [...ids.keys()].map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const mention = new RegExp(`(?<![\\w#-])(?:${names.join("|")})(?![\\w#-])`, "g");
  const prose = (text: string): string => text.replace(mention, (id) => ids.get(id) ?? id);
  const path = (entry: string): string => entry.replace(mention, (id) => fileSafeCardRef(ids.get(id) ?? id));
  return {
    ...card,
    title: prose(card.title),
    ...(card.description !== undefined ? { description: prose(card.description) } : {}),
    acceptance: card.acceptance.map(prose),
    dependsOn: card.dependsOn.map((d) => ids.get(d) ?? d),
    writeScope: card.writeScope.map(path),
  };
}

/** The card's description with `text` added after a blank line, under the same rules as a replaced one. */
function appendedDescription(card: Card, text: string): string {
  const joined = card.description ? `${card.description}\n\n${text}` : text;
  const read = EditCardRequest.shape.description.safeParse(joined);
  if (!read.success)
    throw new Error(
      `the description of ${card.id} with the appended text is refused: ${read.error.issues.map((i) => i.message).join("; ")}`,
    );
  return joined;
}

/** The cards each heart's current head message cancels, as `project/card`: a new card never joins one of them. */
const cancelling = new WeakMap<Heart, Set<string>>();

/** Told which cards a head's message cancels while its actions run: their replacements are cards of their own. */
export function replacing(heart: Heart, cards: string[]): () => void {
  const set = cancelling.get(heart) ?? new Set<string>();
  cancelling.set(heart, set);
  for (const card of cards) set.add(card);
  return () => {
    for (const card of cards) set.delete(card);
  };
}

type CardAction = Extract<
  HeadAction,
  { action: "cancel_card" | "close_card" | "retry_card" | "update_card" | "promote_card" }
>;

/** Whether the card already holds every change of an update_card. */
export function holdsChanges(
  card: Card,
  changes: Extract<CardAction, { action: "update_card" }>["changes"],
): boolean {
  const { lane, descriptionAppend, modelOverride, ...rest } = changes;
  const fields: Record<string, unknown> = card;
  return (
    (modelOverride === undefined || sameValue(card.modelOverride ?? null, modelOverride)) &&
    (lane === undefined || card.backlog === lane) &&
    // An append already ran when the description ends with it: running it again would repeat the text.
    (descriptionAppend === undefined ||
      card.description === descriptionAppend ||
      card.description?.endsWith(`\n\n${descriptionAppend}`) === true) &&
    Object.entries(rest).every(([key, value]) => sameValue(fields[key], value))
  );
}

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Statuses whose cards set_priority changes: no fang runs them (HEART-136). */
const SETTABLE = new Set<Card["status"]>(["backlog", "ready"]);

const priorityText = (c: Card): string => `${cardPriority(c)}${c.rank ? ` · rank ${c.rank}` : ""}`;

const samePriority = (a: Card, b: Card): boolean =>
  cardPriority(a) === cardPriority(b) && (a.rank ?? null) === (b.rank ?? null);

/**
 * What a card already shows of an action sent for it (FIX-132): the action is reported as done, not run again and
 * not failed. Null when it still has something to do, or cannot be done.
 */
function alreadyInPlace(
  action: CardAction,
  card: Card,
  project: string,
  settings: Pick<Settings, "scope">,
): string | null {
  switch (action.action) {
    case "cancel_card":
      return card.status === "cancelled" ? "is already cancelled" : null;
    case "close_card":
      return card.status === "done" ? "is already done" : null;
    case "retry_card":
      // From scratch also throws the earlier work away, which no status shows.
      return action.from !== "scratch" && !["backlog", "blocked", "cancelled"].includes(card.status)
        ? `is already ${card.status}`
        : null;
    case "update_card":
      return holdsChanges(card, action.changes) ? "already holds these changes" : null;
    case "promote_card": {
      if (card.status === "backlog" || card.status === "cancelled") return null;
      if (card.status === "done") return "is already done";
      const { risk, ...fields } = action.fields;
      const promoted: Record<string, unknown> = card;
      const same =
        card.risk === effectiveRisk({ ...card, risk }, project, settings) &&
        Object.entries(fields).every(([key, value]) => sameValue(promoted[key], value));
      return same ? `is already ${card.status}, with these fields` : null;
    }
  }
}

/**
 * Why this action may not release a long-term backlog card, or null (ADR 0109). Only the user moves one: a
 * `promote_card`, or an `update_card` taking it out of the long-term lane (the tick promotes a near-term card), runs
 * only when the user asked for it in that chat. Never for the heart's own promotion, an operator, an analysis
 * proposal applied by itself or a head's automatic turn.
 */
export function longTermRefusal(
  action: Extract<HeadAction, { action: "promote_card" | "update_card" }>,
  card: Card,
  asked: boolean,
): string | null {
  if (asked || !isLongTerm(card)) return null;
  const lane = action.action === "update_card" ? action.changes.lane : undefined;
  if (action.action === "update_card" && (lane === undefined || lane === "long-term")) return null;
  const what = action.action === "promote_card" ? "promotes it" : `moves it to the ${lane} lane`;
  return `${card.id} is in the long-term backlog: boros ${what} only when the user asks for it in this chat, never by itself (ADR 0109). Tell the user why it should move instead`;
}

/** Running head card actions at once (ADR 0026), their audit and undo. */
export class HeartActions {
  async executeNow(
    this: Heart,
    projectSlug: string | null,
    sent: HeadAction,
    origin: string | undefined,
    assigned: Map<string, string>,
    /** Whether the user asked for it (FIX-232), as its batch recorded; without, read from the chat's last turn. */
    asked?: boolean,
  ): Promise<void> {
    // Cards read `#12` in a single-repo project's chats (boros#848).
    const note = (project: string | null, text: string): void =>
      this.noteForHead(
        project,
        project ? displayCardRefs(text, singleRepoProject(this, project)) : text,
        origin,
      );
    // A dependsOn naming `#12`, `repo#12` or an old id: every step below sees the card's own id (HEART-141).
    const action = await this.resolveActionCards(projectSlug, sent);
    // A grooming session may only tidy Ready and backlog cards, within the daily card cap (ADR 0104): the pass holds
    // the cards it changes, so no run starts on them before it ends.
    const grooming = await guardGrooming(this, projectSlug, action, origin);
    try {
      if (grooming?.split && action.action === "update_card")
        note(projectSlug, await splitForGrooming(this, grooming, grooming.split, action));
      else await this.executeResolved(projectSlug, action, origin, assigned, asked, grooming, note);
    } finally {
      grooming?.release();
    }
  }

  /** Run a head action whose cards are resolved and that a grooming session's guard, if any, let through. */
  async executeResolved(
    this: Heart,
    projectSlug: string | null,
    action: HeadAction,
    origin: string | undefined,
    assigned: Map<string, string>,
    asked: boolean | undefined,
    grooming: GroomingPass | null,
    note: (project: string | null, text: string) => void,
  ): Promise<void> {
    // Whether the user asked for the action in its chat (FIX-232): what its batch recorded, else the chat's last turn.
    const userAsked = (): boolean => asked ?? this.userAskedIn(origin);
    if (
      action.action === "cancel_card" ||
      action.action === "close_card" ||
      action.action === "retry_card" ||
      action.action === "update_card" ||
      action.action === "promote_card"
    ) {
      const project = this.ownProject(projectSlug);
      const card = await this.findCard(project, action.card);
      const state = alreadyInPlace(action, card, project.slug, this.d.settings.get());
      if (state) {
        note(projectSlug, `${card.id} ${state}: ${action.action} had nothing left to do.`);
        return;
      }
    }
    switch (action.action) {
      // Reached by the user's tap on an offered command; one the head runs goes through handleHeadOutput.
      case "run_command": {
        // The user's tap on the offered command is their ask (FIX-232).
        note(projectSlug, await this.runForHead(projectSlug, action, true));
        return;
      }
      // Operator actions (ADR 0043, HEART-77): the CLI's command path, audited; a refusal reaches the chat.
      case "eat":
      case "bite":
      case "bask":
      case "resume_quota":
      case "pause_interviews":
      case "resume_interviews":
      case "skip_interview":
      case "requeue_interview": {
        // eat, bask and resume_quota run only when the user asked in this chat, never on an automatic turn (FIX-232).
        const result = await this.operate(
          projectSlug,
          action,
          "head",
          true,
          asked ?? this.userAskedIn(origin),
        );
        if (!result.ok) throw new Error(`${action.action} refused: ${result.refused}`);
        note(projectSlug, `${result.changes}${auditNote(result.undo ? [result.undo] : [])}`);
        return;
      }
      // Heart actions (HEART-157): on the heart itself, audited; a failed precondition refuses them and changes nothing.
      case "restart_heart":
      case "update_heart":
      case "run_doctor":
      case "set_setting": {
        // Switching self-consumption is the user's, like the eat state (boros#1204, FIX-232).
        if (action.action === "set_setting") {
          const held = selfConsumptionHold(action.path, action.value, asked ?? this.userAskedIn(origin));
          if (held) throw new Error(`set_setting refused: ${held}`);
        }
        note(projectSlug, await this.heartAction(projectSlug, action, origin));
        return;
      }
      // Head memory: written at once, audited, undone from the digest.
      case "remember":
      case "update":
      case "forget": {
        note(projectSlug, runMemoryAction(this, projectSlug, action, origin));
        return;
      }
      case "create_cards": {
        // A project chat may only target its own project, or the prey (milk proposals).
        const target = action.project ?? projectSlug;
        if (!target) throw new Error("cards belong to a project");
        if (target !== projectSlug && target !== PREY_SLUG)
          throw new Error(`a chat can only create cards in its own project or in ${PREY_SLUG}`);
        // Grooming's creations count toward its daily cap, and each, a backlog card's too, is audited with undo.
        await this.createHeadCards(
          projectSlug,
          target,
          action.cards,
          assigned,
          note,
          grooming
            ? {
                creating: (c) => grooming.claim(new Date(c.createdAt)),
                created: (c) => grooming.created(c),
                auditBacklog: true,
              }
            : {},
        );
        return;
      }
      case "analyze": {
        const project = action.project ?? projectSlug;
        if (!project) throw new Error("an analysis belongs to a project: name it");
        if (projectSlug && project !== projectSlug)
          throw new Error("a project's chat can only analyse its own project");
        // The analysis chat follows the mode of the chat that asked: in an autonomous one nobody reads the report.
        const mode = origin ? this.sessions.chatMode(origin) : undefined;
        const chat = this.startAnalysis(project, action.type, mode);
        note(projectSlug, `The ${action.type} analysis of ${project} runs in its own chat, "${chat.title}".`);
        return;
      }
      case "fetch_reference": {
        const fetched = await this.provisioner.fetchReference(action);
        this.systemMessage(projectSlug, fetched, origin);
        const headId = origin ?? this.heads.get(projectSlug ?? "");
        if (headId) {
          const turn = await this.sessions.send(headId, fetched, "heart");
          await this.handleHeadOutput(projectSlug, turn.text, headId);
        }
        return;
      }
      case "release": {
        if (!projectSlug) throw new Error("releases belong to a project");
        const project = this.projects.get(projectSlug);
        for (const repo of project.repos) {
          const git = new Git(repo.path);
          await git.run("tag", action.version);
          if ((await git.tryRun("remote", "get-url", "origin")).ok)
            await git.tryRun("push", "origin", action.version);
        }
        note(projectSlug, `Released ${action.version}.`);
        return;
      }
      case "reply_fang": {
        const project = this.ownProject(projectSlug);
        const fang = this.runner.fangOf(project.slug, action.card);
        if (!fang) throw new Error(`${action.card} is not running: there is no fang to answer`);
        this.sessionMessage(project.slug, fang, "Answer from the boros chat:");
        // A waiting fang takes it as the user's answer; a working one as steering, as from its own tab.
        if (!this.runner.deliverReply(fang, action.text))
          void this.sessions.send(fang, action.text).catch(() => {});
        const entry = this.audit(project.slug, action.card, "reply_fang", describeAction(action), null);
        note(projectSlug, `Answered ${action.card}'s fang (${entry.id} in the digest).`);
        return;
      }
      case "reply_reviewer": {
        const project = this.ownProject(projectSlug);
        const { card } = await this.actionCard(project, action);
        const reviewer = this.runner.reviewerWaiting(project.slug, card.id);
        if (!reviewer)
          throw new Error(`no reviewer of ${card.id} waits for an answer: there is no reviewer to answer`);
        this.sessionMessage(project.slug, reviewer, "Answer from the boros chat:");
        if (!this.runner.deliverReply(reviewer, action.text))
          throw new Error(`${card.id}'s reviewer stopped waiting before the answer reached it`);
        const entry = this.audit(
          project.slug,
          card.id,
          "reply_reviewer",
          describeAction({ ...action, card: card.id }),
          null,
        );
        note(projectSlug, `Answered ${card.id}'s reviewer (${entry.id} in the digest).`);
        return;
      }
      case "cancel_card": {
        const project = this.ownProject(projectSlug);
        const card = await this.unfinishedCard(project, action.card);
        const running = await this.cancelCard(project, card, action.reason);
        const entry = this.audit(project.slug, card.id, "cancel_card", describeAction(action), card);
        note(
          projectSlug,
          running
            ? `Cancelling ${card.id}: it stops at its next step; its work stays on its branch.${auditNote([entry.id])}`
            : `Cancelled ${card.id}.${auditNote([entry.id])}`,
        );
        return;
      }
      case "keep_card": {
        const project = this.ownProject(projectSlug);
        const card = await this.findCard(project, action.card);
        if (card.status !== "backlog")
          throw new Error(
            `${card.id} is ${card.status}, not in the backlog: only a backlog card is kept there`,
          );
        await this.keepCard(project, card, action.reason);
        note(projectSlug, `Kept ${card.id} in the backlog; the digest lists why.`);
        return;
      }
      case "close_card": {
        const project = this.ownProject(projectSlug);
        const closed = await this.closeCard(project, action);
        if (!closed) {
          note(projectSlug, `${action.card} is already done: its own run merged it.`);
          return;
        }
        const { before, commit, branch } = closed;
        const entry = this.audit(project.slug, before.id, "close_card", describeAction(action), before);
        note(
          projectSlug,
          `Closed ${before.id} as done: ${commit.slice(0, 10)} is on ${branch}.${auditNote([entry.id])}`,
        );
        return;
      }
      case "retry_card": {
        const project = this.ownProject(projectSlug);
        const before = await this.findCard(project, action.card);
        const from = action.from ?? "branch";
        // The instruction reaches the fang in its retry brief, next to why the card is retried (HEART-156).
        const reason = action.instruction
          ? `${action.reason}\n\n**Instruction:** ${action.instruction}`
          : action.reason;
        const { branch, found, closed } = await this.retryCard(project.slug, action.card, reason, from);
        const entry = this.audit(project.slug, action.card, "retry_card", describeAction(action), before);
        const where =
          from === "scratch"
            ? `restarts from scratch on a new branch ${branch}${closed.length > 0 ? ` (closed ${closed.map((n) => `#${n}`).join(", ")})` : ""}`
            : found
              ? `continues on branch ${branch}`
              : "starts from the default branch (its branch no longer exists)";
        note(projectSlug, `${action.card} is back in Ready; it ${where}.${auditNote([entry.id])}`);
        return;
      }
      case "update_card": {
        const project = this.ownProject(projectSlug);
        const card = await this.unfinishedCard(project, action.card);
        if (action.changes.modelOverride !== undefined) {
          // The same pin the UI sets (UI-51): validated against the catalogue, saved with the card, audited and undone
          // like any other change of it.
          const pin = action.changes.modelOverride;
          // A grooming session's guard already holds the card's edit.
          await this.setModelOverride(project.slug, card.id, pin, { held: grooming !== null });
          const entry = this.audit(project.slug, card.id, "update_card", describeAction(action), card);
          note(
            projectSlug,
            `${card.id} ${pin ? `is pinned to ${pin.model} on ${pin.runtime}${pin.effort ? ` (${pin.effort})` : ""}` : "has no model pin now: the routing matrix decides"}.${auditNote([entry.id])}`,
          );
          return;
        }
        const { lane, descriptionAppend, priority, rank, priorityCritical, ...rest } = action.changes;
        const parked = longTermRefusal(action, card, userAsked());
        if (parked) throw new Error(parked);
        if (card.status === "backlog") {
          const refused = Object.keys(action.changes).filter((f) => !BACKLOG_CHANGES.has(f));
          if (refused.length > 0)
            throw new Error(
              `${card.id} is in the backlog, where ${refused.join(", ")} cannot be set: promote it with promote_card`,
            );
        } else if (lane) throw new Error(`${card.id} is ${card.status}: only a backlog card has a lane`);
        const updated = withPriorityChange(
          Card.parse({
            ...card,
            ...rest,
            ...(descriptionAppend ? { description: appendedDescription(card, descriptionAppend) } : {}),
            ...(lane ? { backlog: lane } : {}),
          }),
          { priority, rank, priorityCritical },
        );
        const all = await this.cards(project);
        if (action.changes.dependsOn) this.refuseDeadDependencies(all, new Map(), [updated]);
        if (action.changes.consumes) this.refuseUnknownContracts(all, [updated]);
        await this.backend.updateCard(project, updated);
        this.cacheCard(project.slug, updated);
        this.runner.amend(project.slug, updated);
        const changed = Object.keys(action.changes).join(", ");
        await this.backend.comment(
          project,
          updated,
          `### boros updated this card\n\nChanged: ${changed}.\n\n${action.reason}`,
        );
        this.hub.publish(
          { type: "card.updated", project: project.slug, cardId: updated.id, status: updated.status },
          project.slug,
        );
        const entry = this.audit(project.slug, updated.id, "update_card", describeAction(action), card);
        note(projectSlug, `Updated ${updated.id} (${changed}).${auditNote([entry.id])}`);
        return;
      }
      case "set_priority": {
        const project = this.ownProject(projectSlug);
        note(projectSlug, await this.setPriorities(project, action));
        return;
      }
      case "promote_card": {
        const project = this.ownProject(projectSlug);
        const card = await this.findCard(project, action.card);
        if (card.status !== "backlog")
          throw new Error(`${card.id} is ${card.status}, not in the backlog: change it with update_card`);
        // The card as the board has it now: parked long-term since a promotion was planned, it stays (ADR 0109).
        const parked = longTermRefusal(action, card, userAsked());
        if (parked) throw new Error(parked);
        const { priority, rank, priorityCritical, ...fields } = action.fields;
        const asked = withPriorityChange(
          Card.parse({ ...card, ...fields, status: "ready", backlog: undefined }),
          { priority, rank, priorityCritical },
        );
        // The files its scope implies (FIX-229) join it, and never count toward the cap.
        const implied = impliedScopeOf(this, project);
        const promoted: Card = { ...asked, writeScope: implied.add(asked) };
        const all = await this.cards(project);
        this.refuseDeadDependencies(all, new Map(), [promoted]);
        this.refuseUnknownContracts(all, [promoted]);
        const over = refuseOverCap([promoted], this.d.settings.get().scheduler.scopeCap, undefined, (c) =>
          implied.countable({ ...c, repo: promoted.repo }),
        );
        if (over) throw new Error(over);
        const ready = { ...promoted, risk: effectiveRisk(promoted, project.slug, this.d.settings.get()) };
        // The fields first, still in the backlog: the move to Ready is a status change, with its event.
        const planned: Card = { ...ready, status: "backlog" };
        await this.backend.updateCard(project, planned);
        this.cacheCard(project.slug, planned);
        await this.setCardStatus(project, planned, "ready");
        await this.backend.comment(
          project,
          ready,
          `### boros promoted this card from the ${card.backlog ?? "near-term"} backlog to Ready`,
        );
        const entry = this.audit(project.slug, ready.id, "promote_card", describeAction(action), card);
        note(projectSlug, `Promoted ${ready.id} to Ready (risk ${ready.risk}).${auditNote([entry.id])}`);
        return;
      }
      case "adopt_items": {
        const project = this.ownProject(projectSlug);
        this.adopt.validate(project, action.repo, action.items);
        note(projectSlug, `Adopting ${action.items.join(", ")}: the heart copies them in one pull request.`);
        const run: Promise<void> = this.adopt
          .adopt(project, action.repo, action.items)
          .then((r) => {
            const left = r.skipped.length > 0 ? ` Left out: ${r.skipped.join("; ")}.` : "";
            const how = {
              merged: `merged (${r.pr})`,
              nothing_to_adopt: "nothing to adopt",
              review_changes: `the review asked for changes (${r.pr}); adapting them needs a card`,
              ci_failed: `CI failed (${r.pr})`,
              conflict: `the branch conflicts with the default branch (${r.pr})`,
            }[r.outcome];
            note(projectSlug, `${r.card}: ${r.adopted.join(", ") || "no item"} — ${how}.${left}`);
          })
          .catch((e) => note(projectSlug, `Adoption failed: ${e instanceof Error ? e.message : String(e)}`))
          .finally(() => this.adoptions.delete(run));
        this.adoptions.add(run);
        return;
      }
      case "create_spec": {
        const project = this.ownProject(projectSlug);
        // Checked by the reader first: an invalid spec is refused with its errors, and nothing is written.
        const created = await this.specDocs.create(project, action);
        const audited = created.flatMap((spec) =>
          spec.phases.map(
            (c) =>
              this.audit(
                project.slug,
                c.id,
                "create_cards",
                `${c.id} ${c.title} (${spec.dir}, phase ${c.spec?.phase ?? "?"})`,
                null,
              ).id,
          ),
        );
        note(
          projectSlug,
          `${created
            .map(
              (spec) =>
                `Spec ${spec.dir} in ${spec.repo}: docs pull request card ${spec.docs.id}; phase cards ${spec.phases.map((c) => `${c.id} (${c.spec?.phase ?? "?"})`).join(", ")}, which start once it merges.`,
            )
            .join(" ")}${auditNote(audited)}`,
        );
        for (const spec of created) {
          const run: Promise<void> = spec.run
            .then((r) => {
              const how = {
                merged: `merged (${r.pr}); its phase cards can start`,
                review_changes: `the review asked for changes (${r.pr}); ${r.card} is blocked`,
                ci_failed: `CI failed (${r.pr}); ${r.card} is blocked`,
                conflict: `the branch conflicts with the default branch (${r.pr}); ${r.card} is blocked`,
              }[r.outcome];
              note(projectSlug, `${r.card}: the spec ${r.dir} — ${how}.`);
            })
            .catch((e) =>
              note(
                projectSlug,
                `${spec.docs.id}: the docs pull request of ${spec.dir} failed: ${e instanceof Error ? e.message : String(e)}`,
              ),
            )
            .finally(() => this.adoptions.delete(run));
          this.adoptions.add(run);
        }
        return;
      }
      case "start_rescue": {
        const project = this.ownProject(projectSlug);
        const r = await this.startRescue(project.slug, action.goal);
        note(projectSlug, `Rescue ${r.card.id} started; the user talks to it in its own tab.`);
        return;
      }
      case "register_project": {
        this.provisioner.registerProject(action);
        note(projectSlug, `Project ${action.slug} adopted. Its repositories were not touched.`);
        return;
      }
      case "create_project": {
        const project = await this.provisioner.createProject(action);
        note(
          projectSlug,
          `Project ${project.slug} created: ${project.repos.map((r) => r.github).join(", ")}.`,
        );
        return;
      }
    }
  }

  /**
   * Which of the head's new cards are already tracked (HEART-109), by the id the head sent. A card that depends on
   * the tracked one follows it up, one that produces a contract it lacks is more than it, and one the message cancels
   * is being replaced: none of these is its duplicate.
   */
  async matchNewCards(
    this: Heart,
    project: Project,
    matcher: ProblemMatcher,
    cards: Array<BacklogNewCard | ReadyNewCard>,
    existing: Card[],
    assigned: Map<string, string>,
  ): Promise<Map<string, Match>> {
    const cancelled = cancelling.get(this);
    // The cards this message already created are its own: they are not duplicates of one another.
    const own = new Set(assigned.values());
    const tracked = this.trackedProblems(project, existing).filter(
      (t) => !own.has(t.ref) && !cancelled?.has(`${project.slug}/${t.ref}`),
    );
    const matches = new Map<string, Match>();
    for (const c of cards) {
      const dependsOn = "dependsOn" in c ? c.dependsOn : [];
      const produces = "produces" in c ? c.produces : [];
      const candidate: Candidate = {
        planned: true,
        title: c.title,
        paths: "writeScope" in c ? c.writeScope : [],
        evidence: ("acceptance" in c ? c.acceptance.join(" ") : (c.description ?? "")).slice(0, 600),
      };
      const match = await matcher.match(
        project,
        candidate,
        tracked.filter((t) => !dependsOn.includes(t.ref)),
      );
      const { same } = match;
      if (!same) {
        matches.set(c.id, match);
        continue;
      }
      // A dependency needs a card to wait for: a sweep item is none.
      const awaited = cards.some((o) => "dependsOn" in o && o.dependsOn.includes(c.id));
      const more = same.kind === "card" ? produces.some((p) => !same.card.produces.includes(p)) : awaited;
      matches.set(c.id, more ? { related: same } : match);
    }
    return matches;
  }

  /** create_cards: the cards already tracked join what tracks them, the rest are created (HEART-109). */
  async createHeadCards(
    this: Heart,
    projectSlug: string | null,
    target: string,
    asked: Array<BacklogNewCard | ReadyNewCard>,
    assigned: Map<string, string>,
    note: (project: string | null, text: string) => void,
    opts: {
      /**
       * Asked with each card right before it is created (a grooming session's daily cap holds its place on the day it
       * is created); throwing refuses that card and the ones after it.
       */
      creating?: (card: Card) => void;
      /** Told of each card the action creates, as it is created (a grooming session's daily cap counts them). */
      created?: (card: Card) => void;
      /** Audit a new backlog card too, not only a Ready one (grooming: every action it takes can be undone). */
      auditBacklog?: boolean;
    } = {},
  ): Promise<void> {
    const project = this.projects.get(target);
    const listed = await this.backend.listCards(project);
    // Dependencies on existing cards by their ids, however the head named them (HEART-141); the batch's own
    // placeholders, and those of earlier actions of the message, are resolved when the cards are created.
    const own = new Set([...asked.map((c) => c.id), ...assigned.keys()]);
    const wanted = asked.map((c) =>
      "dependsOn" in c ? { ...c, dependsOn: this.dependencyIds(target, listed, c.dependsOn, own) } : c,
    );
    const sent = wanted.map((c) => c.id);
    const repeated = sent.filter((id, i) => sent.indexOf(id) !== i);
    if (repeated.length > 0)
      throw new Error(
        `card id(s) repeated in one action: ${[...new Set(repeated)].join(", ")}. Give each new card its own placeholder.`,
      );
    const matcher = new ProblemMatcher(this.judge);
    // The judge is asked before filing, so that other problems do not wait for it.
    await this.matchNewCards(project, matcher, wanted, listed, assigned);
    await this.filing(project, async () => {
      const existing = await this.backend.listCards(project);
      const matches = await this.matchNewCards(project, matcher, wanted, existing, assigned);
      const fresh = wanted.filter((c) => !matches.get(c.id)?.same);
      // The heart assigns the ids: never one a card used before, nor one another chat is creating.
      const sent = fresh.map((c) => c.id);
      const ids = this.cardIds.assign(
        target,
        existing.map((c) => c.id),
        sent,
      );
      const renamed = new Map(sent.map((id, i) => [id, ids[i] ?? id]));
      for (const [id, { same }] of matches) if (same?.kind === "card") renamed.set(id, same.ref);
      const refs = new Map([...assigned, ...renamed]);
      // Placeholders are replaced everywhere in a card, its write scope included (FIX-258): a scope naming
      // `brain/changelog.d/WEB-?1.md` names the card's own fragment once it has its id, as a file may (`web-12`).
      const files = new Map([...refs].map(([from, to]) => [from, fileSafeCardRef(to)]));
      // A Ready card's scope also holds the files it implies (FIX-229), which never count toward the cap.
      const implied = impliedScopeOf(this, project);
      const cards = fresh.map((c) => {
        const resolved = resolveCardRefs(c, refs);
        const id = renamed.get(c.id) ?? c.id;
        return {
          ...resolved,
          ...("writeScope" in resolved && {
            writeScope: implied.add({
              id,
              repo: resolved.repo,
              writeScope: resolveScopeIds(resolved.writeScope, files),
            }),
          }),
          id,
        };
      });
      try {
        const deps = cards.map((c) => ({ id: c.id, dependsOn: "dependsOn" in c ? c.dependsOn : [] }));
        this.refuseDeadDependencies(existing, new Map(ids.map((id) => [id, "ready" as const])), deps);
        this.refuseDependencyCycles(existing, deps);
        this.refuseUnknownContracts(
          existing,
          cards.map((c) => ({
            id: c.id,
            consumes: "consumes" in c ? c.consumes : [],
            produces: "produces" in c ? c.produces : [],
          })),
        );
        // No Ready card wider than the cap (HEART-114): the head splits it before creating it.
        const repoOf = new Map(cards.map((c) => [c.id, c.repo]));
        const over = refuseOverCap(
          cards.map((c) => ({ id: c.id, writeScope: "writeScope" in c ? c.writeScope : undefined })),
          this.d.settings.get().scheduler.scopeCap,
          undefined,
          (c) => implied.countable({ ...c, repo: repoOf.get(c.id) ?? project.repos[0]?.name ?? "" }),
        );
        if (over) throw new Error(over);
      } catch (e) {
        this.cardIds.release(target, ids);
        throw e;
      }
      const joined: string[] = [];
      for (const c of wanted) {
        const same = matches.get(c.id)?.same;
        if (!same) continue;
        const evidence = "acceptance" in c ? c.acceptance.join(" ") : (c.description ?? "");
        await this.joinProblem(project, same, "the head", `${c.title}: ${evidence}`);
        if (same.kind === "card") assigned.set(c.id, same.ref);
        const status = same.kind === "card" ? `, ${same.card.status}` : "";
        joined.push(`joined ${same.ref} (you sent ${c.id}${status})`);
      }
      const created: string[] = [];
      const audited: string[] = [];
      // Each card is its new issue (boros#850): the heart's id is only a handle until the issue exists, and the cards
      // created after it name it by its issue reference.
      const final = new Map<string, string>();
      const made: Card[] = [];
      for (const [i, c] of cards.entries()) {
        const card = withFinalRefs(this.newCard(target, c), final);
        const withRisk: Card = {
          ...card,
          risk: effectiveRisk(card, target, this.d.settings.get()),
          issueIdentity: true,
        };
        const create = async (): Promise<Card> => {
          opts.creating?.(withRisk);
          return this.backend.createCard(project, withRisk);
        };
        const saved = await create().catch((e) => {
          // The failed card may have left an issue behind, so its id stays reserved; the rest are free.
          this.cardIds.release(target, ids.slice(i + 1));
          const before = created.length > 0 ? ` Created before the failure: ${created.join(", ")}.` : "";
          throw new Error(`creating ${c.id}: ${e instanceof Error ? e.message : String(e)}.${before}`, {
            cause: e,
          });
        });
        if (saved.id !== c.id) final.set(c.id, saved.id);
        made.push(saved);
        opts.created?.(saved);
        const asked = sent[i] ?? saved.id;
        assigned.set(asked, saved.id);
        const related = matches.get(asked)?.related;
        if (related) await this.relateCard(project, saved, related);
        const tags = [
          asked !== saved.id ? `you sent ${asked}` : "",
          saved.issue && !isIssueCardId(saved.id) ? `#${saved.issue.number}` : "",
          saved.backlog ? `backlog ${saved.backlog}` : "",
          related ? `related: ${related.ref}` : "",
        ]
          .filter(Boolean)
          .join(", ");
        created.push(tags ? `${saved.id} (${tags})` : saved.id);
        if (saved.status === "ready" || opts.auditBacklog)
          audited.push(this.audit(target, saved.id, "create_cards", describeNewCard(c), null).id);
      }
      await this.pointAtNewCards(project, made, final, created);
      const where = target !== projectSlug ? ` in ${target}` : "";
      const summary =
        created.length > 0
          ? `Created ${created.length} card(s)${where}: ${created.join(", ")}`
          : `Created no card${where}`;
      const same = joined.length > 0 ? `; already tracked, so ${joined.join(", ")}` : "";
      note(projectSlug, `${summary}${same}${auditNote(audited)}`);
    });
  }

  /**
   * The cards of one create_cards that name a card created after them (in a dependency or in prose) still hold its
   * provisional id: each is rewritten to name it by its issue reference (boros#850). `created` lists what the action
   * made, for the head when a rewrite fails.
   */
  async pointAtNewCards(
    this: Heart,
    project: Project,
    made: Card[],
    final: ReadonlyMap<string, string>,
    created: string[],
  ): Promise<void> {
    for (const card of made) {
      const fixed = withFinalRefs(card, final);
      if (JSON.stringify(fixed) === JSON.stringify(card)) continue;
      try {
        await this.backend.updateCard(project, fixed);
      } catch (e) {
        throw new Error(
          `naming the new cards by their issues in ${card.id}: ${e instanceof Error ? e.message : String(e)}. Created: ${created.join(", ")}.`,
          { cause: e },
        );
      }
      this.cacheCard(project.slug, fixed);
    }
  }

  /**
   * set_priority (HEART-136): the priority and rank of several backlog or Ready cards, each issue rewritten, in one
   * undo entry. An unknown, finished or running card is skipped and listed with its status (FIX-242); only when
   * none can change does the action fail. A write that fails puts back the cards already written. Resolves with
   * the note for the head.
   */
  async setPriorities(
    this: Heart,
    project: Project,
    action: Extract<HeadAction, { action: "set_priority" }>,
  ): Promise<string> {
    const all = new Map((await this.cards(project)).map((c) => [c.id, c]));
    const refused = new Map<string, string[]>();
    const refuse = (why: string, id: string): void => {
      refused.set(why, [...(refused.get(why) ?? []), id]);
    };
    const wanted: Array<{ card: Card; updated: Card }> = [];
    for (const want of action.cards) {
      const card = all.get(want.card);
      if (!card) refuse("unknown", want.card);
      else if (card.status === "done" || card.status === "cancelled") refuse(card.status, card.id);
      else if (this.running.has(`${project.slug}/${card.id}`) || !SETTABLE.has(card.status))
        refuse("running or not in the backlog or Ready", `${card.id} (${card.status})`);
      else
        wanted.push({
          card,
          updated: withPriorityChange(card, { priority: want.priority, rank: want.rank }),
        });
    }
    const skippedText = [...refused].map(([why, ids]) => `${why}: ${ids.join(", ")}`).join("; ");
    if (wanted.length === 0 && refused.size > 0)
      throw new Error(`set_priority changed nothing: ${skippedText}`);
    const skipped = refused.size > 0 ? ` Skipped, not in the backlog or Ready (${skippedText}).` : "";
    const changing = wanted.filter(({ card, updated }) => !samePriority(card, updated));
    const listed = (cards: Card[]): string => cards.map((c) => `${c.id} ${priorityText(c)}`).join(", ");
    if (changing.length === 0)
      return `${listed(wanted.map((w) => w.card))} already hold these priorities: set_priority had nothing left to do.${skipped}`;
    // Each write starts from the card as cached right now and changes only its priority and rank (FIX-131): the
    // scheduler may start or change a listed card while earlier issues are written, and a copy read before those
    // writes would put back its old status.
    const priorityOf = (from: Card, to: Card): Card =>
      withPriorityChange(this.cachedCard(project.slug, from.id) ?? from, {
        priority: cardPriority(to),
        rank: to.rank ?? null,
      });
    const written: Card[] = [];
    const saved: Card[] = [];
    for (const { card, updated } of changing) {
      const fresh = priorityOf(card, updated);
      try {
        await this.backend.updateCard(project, fresh);
      } catch (e) {
        // One action, one outcome: the cards already written get their previous values back.
        for (const before of written.reverse()) {
          const restored = priorityOf(before, before);
          await this.backend.updateCard(project, restored).then(
            () => this.cacheCard(project.slug, restored),
            (u) => this.problem(u, `restoring ${before.id}'s priority after a failed set_priority`),
          );
        }
        throw new Error(
          `set_priority changed nothing: writing ${card.id} failed: ${e instanceof Error ? e.message : String(e)}`,
          { cause: e },
        );
      }
      this.cacheCard(project.slug, fresh);
      written.push(card);
      saved.push(fresh);
    }
    for (const [i, { card }] of changing.entries()) {
      const updated = saved[i] ?? card;
      await this.backend
        .comment(
          project,
          updated,
          `### boros set this card's priority\n\n${priorityText(card)} → ${priorityText(updated)}.\n\n${action.reason}`,
        )
        .catch((e) => this.problem(e, `commenting on ${updated.id}'s priority`));
      this.hub.publish(
        { type: "card.updated", project: project.slug, cardId: updated.id, status: updated.status },
        project.slug,
      );
    }
    const ids = changing.map((c) => c.card.id);
    const entry = this.audit(
      project.slug,
      ids.join(", "),
      "set_priority",
      describeAction(action),
      changing.map((c) => c.card),
    );
    return `Set the priority of ${listed(saved)}.${skipped}${auditNote([entry.id])}`;
  }

  /** A card action a head ran without waiting goes in the undo log and the project's digest (ADR 0026). */
  audit(
    this: Heart,
    project: string,
    card: string,
    action: UndoEntry["action"],
    summary: string,
    before: Card | Card[] | null,
  ): UndoEntry {
    const entry = this.undoLog.record({ project, card, action, summary, before });
    this.hub.publish({ type: "digest.updated", project }, project);
    return entry;
  }

  /** Cancel a card: a running one stops at its next step. Resolves true when it was running. */
  async cancelCard(this: Heart, project: Project, card: Card, reason: string): Promise<boolean> {
    if (this.runner.cancel(project.slug, card.id, reason)) {
      this.cancelResearch(project.slug, card.id);
      return true;
    }
    await this.setCardStatus(project, card, "cancelled");
    await this.backend.comment(project, card, `### boros cancelled this card\n\n${reason}`);
    return false;
  }

  /**
   * Close an unfinished card whose fix is already on the default branch. A running one stops first and its work
   * stays on its branch. Resolves with the card as it was and the commit's full SHA, or null when its own run merged
   * it first.
   */
  async closeCard(
    this: Heart,
    project: Project,
    action: Extract<HeadAction, { action: "close_card" }>,
  ): Promise<{ before: Card; commit: string; branch: string } | null> {
    const before = await this.unfinishedCard(project, action.card);
    const { commit, branch } = await this.commitOnDefaultBranch(project, before, action.commit);
    const key = `${project.slug}/${before.id}`;
    if (this.editing.has(key)) throw new Error(`another change of ${before.id} is being saved: try again`);
    // No new run starts while the card is being closed.
    this.editing.add(key);
    try {
      const why = `Closing it as done: its fix is already on \`${branch}\` (commit ${commit}). ${action.reason}`;
      const run = this.running.get(key);
      if (run) {
        await this.cancelCard(project, before, why);
        await run;
        if ((await this.findCard(project, before.id)).status === "done") return null;
      }
      // The janitor deletes a done card's worktree: keep unmerged work on the branch first.
      await this.dropWorktree(project, before);
      await this.setCardStatus(project, before, "done", { merged: false });
      await this.backend.comment(
        project,
        before,
        `### boros closed this card as done\n\nIts fix is already on \`${branch}\`: commit ${commit}.\n\n${action.reason}`,
      );
      await this.backend
        .closePullRequests(project, before, `Closed: the fix of ${before.id} is already in ${commit}.`)
        .catch((e) => this.problem(e, `closing ${before.id}'s pull request`));
      return { before, commit, branch };
    } finally {
      this.editing.delete(key);
    }
  }

  /** The full SHA of `sha` when the card's repository has it on its default branch (origin's, when it has one). */
  async commitOnDefaultBranch(
    this: Heart,
    project: Project,
    card: Card,
    sha: string,
  ): Promise<{ commit: string; branch: string }> {
    const repo = project.repos.find((r) => r.name === card.repo);
    if (!repo) throw new Error(`card ${card.id} targets unknown repo "${card.repo}"`);
    const git = new Git(repo.path);
    const remote = (await git.tryRun("remote", "get-url", "origin")).ok;
    const fetched = remote ? await git.tryRun("fetch", "origin") : null;
    const name = await git.defaultBranch();
    const branch = remote ? `origin/${name}` : name;
    const found = await git.tryRun("rev-parse", "--verify", "--quiet", `${sha}^{commit}`);
    if (found.ok && (await git.tryRun("merge-base", "--is-ancestor", found.out, branch)).ok)
      return { commit: found.out, branch: name };
    const stale = fetched && !fetched.ok ? ` (fetching origin failed: ${fetched.out})` : "";
    throw new Error(`commit ${sha} is not on the default branch ${name} of ${repo.name}${stale}`);
  }

  // ---------- heart actions (HEART-157) ----------

  /**
   * Run a heart action for a head or the operator, without Face ID: restart the heart, update it, run doctor or change
   * a setting. A failed precondition throws with the reason before anything changes; otherwise the action is written
   * to the undo log (under the chat's project, else boros's) with its reason. Resolves with the result for the head.
   */
  async heartAction(
    this: Heart,
    chatProject: string | null,
    action: HeartAction,
    origin: string | undefined,
  ): Promise<string> {
    const project = chatProject ?? BOROS_SLUG;
    const audit = (summary: string): UndoEntry => this.audit(project, "heart", action.action, summary, null);
    const refuse = (why: string): never => {
      throw new Error(`${action.action} refused: ${why}`);
    };
    switch (action.action) {
      case "restart_heart": {
        const now = this.now();
        const minutes = this.d.settings.get().operator.restartMinIntervalMinutes;
        const last = this.d.db.kvGet(LAST_RESTART_KEY);
        const lastAt = last ? Date.parse(last) : Number.NaN;
        if (minutes > 0 && Number.isFinite(lastAt)) {
          const next = new Date(lastAt + minutes * 60_000);
          if (next.getTime() > now.getTime())
            refuse(
              `the heart was restarted at ${new Date(lastAt).toISOString()}; the next restart is allowed at ${next.toISOString()} (operator.restartMinIntervalMinutes is ${minutes})`,
            );
        }
        if (this.updater.isRestarting()) refuse("a restart is already under way");
        const blockers = this.restartBlockers();
        if (blockers.length > 0)
          refuse(`a restart now would cut ${blockers.join(", ")}: ask again once it ends`);
        const entry = audit(describeHeartAction(action));
        this.d.db.kvSet(LAST_RESTART_KEY, now.toISOString());
        this.rememberRestart({
          kind: "restart",
          project: chatProject,
          chat: origin ?? null,
          undo: entry.id,
          at: now.toISOString(),
          release: null,
        });
        this.inBackground(this.restartHeart(), "restart_heart");
        const sessions = this.d.supervisor
          ? "running sessions keep running in the supervisor and the next heart reattaches them"
          : "running cards are checkpointed first and resume after it";
        return `Restarting the heart through its service controller in a moment: ${sessions}. The result is posted here once it is back.${auditNote([entry.id])}`;
      }
      case "update_heart": {
        if (this.updater.isRestarting()) refuse("a restart is already under way");
        // Recorded first: an update that applies restarts the heart before updateNow returns.
        const entry = audit(describeHeartAction(action));
        const pending: PendingRestart = {
          kind: "update",
          project: chatProject,
          chat: origin ?? null,
          undo: entry.id,
          at: this.now().toISOString(),
          release: null,
        };
        this.rememberRestart(pending);
        let result: HeartUpdateResult;
        try {
          result = await this.updater.updateNow();
        } catch (e) {
          result = { outcome: "failed", release: null, why: e instanceof Error ? e.message : String(e) };
        }
        if (result.outcome === "restarting") this.rememberRestart({ ...pending, release: result.release });
        else this.d.db.kvSet(HEART_RESTART_KEY, "");
        const line = {
          restarting: `Updating the heart to ${result.release ?? "the newest version"}: it restarts now; the result is posted here once it is back.`,
          current: `The heart already runs the newest version${result.release ? ` (${result.release})` : ""}: nothing to update.`,
          waiting: `The update is not applied yet: ${result.why ?? ""}.`,
          failed: `The update failed: ${result.why ?? "no reason recorded"}. The heart keeps running ${result.release ?? "its version"}.`,
        }[result.outcome];
        return withResult(`${line}${auditNote([entry.id])}`, result);
      }
      case "run_doctor": {
        const result = await (this.d.doctor ?? (() => this.runDoctor()))();
        const fails = result.checks.filter((c) => c.status === "fail").length;
        const warns = result.checks.filter((c) => c.status === "warn").length;
        const isolated = result.isolation
          .map((r) => `${r.runtime} ${r.passed ? "passed" : "FAILED"}`)
          .join(", ");
        const line = `Doctor: ${result.problems === 0 ? "no problem" : `${result.problems} problem(s)`} (${fails} failed check(s), ${warns} warning(s)); isolation test: ${isolated || "no runtime"}.`;
        const entry = audit(`${describeHeartAction(action)}\n${line}`);
        return withResult(`${line}${auditNote([entry.id])}`, result);
      }
      case "set_setting": {
        const { path, value } = action;
        if (value === undefined) refuse("it needs a value");
        if (lockedSetting(path))
          refuse(`${path} guards boros against its own agents: only the user changes it, in Settings`);
        const store = this.d.settings;
        const from = settingAt(store.get(), path);
        const patch = path.split(".").reduceRight<unknown>((acc, part) => ({ [part]: acc }), value);
        let next: Settings;
        try {
          next = store.preview(patch);
        } catch (e) {
          return refuse(
            `${path} cannot be ${JSON.stringify(value)}: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
        const to = settingAt(next, path);
        // The schema drops a key it does not know: the value would not be set.
        if (to === undefined) refuse(`${path} is not a setting`);
        const result: SettingResult = { path, from: from ?? null, to, needsRestart: needsRestart(path) };
        if (JSON.stringify(from) === JSON.stringify(to))
          return withResult(`${path} is already ${JSON.stringify(to)}: set_setting had nothing left to do.`, {
            ...result,
            needsRestart: false,
          });
        store.update(patch);
        const applies = result.needsRestart
          ? " It applies after a restart: the heart reads it only when it starts (restart_heart)."
          : path.startsWith("selfConsumption")
            ? " It applies at the next tick."
            : " It applies at once.";
        const line = `Set ${path} from ${JSON.stringify(from)} to ${JSON.stringify(to)}.${applies}`;
        const entry = audit(`${describeHeartAction(action)}\n${line}`);
        return withResult(`${line}${auditNote([entry.id])}`, result);
      }
    }
  }

  /** Keep what a restart asked for a heart action must tell once the next heart is up. */
  rememberRestart(this: Heart, pending: PendingRestart): void {
    this.d.db.kvSet(HEART_RESTART_KEY, JSON.stringify(pending));
  }

  /**
   * restart_heart's restart, after a moment for its result to reach the head: without a supervisor the sessions run in
   * this process, so running cards are checkpointed first; with one they keep running and are reattached.
   */
  async restartHeart(this: Heart): Promise<void> {
    await new Promise((r) => setTimeout(r, RESTART_DELAY_MS));
    if (!this.d.supervisor) await this.checkpointRunning();
    this.d.log?.warn("restart_heart: restarting the heart");
    this.updater.restartNow();
  }

  /**
   * Once a heart is up after a restart a heart action asked for: tell the chat that asked how it went. `resumed` lists
   * the cards the restart interrupted, resumed by the recovery.
   */
  async announceRestart(this: Heart, resumed: string[]): Promise<void> {
    const raw = this.d.db.kvGet(HEART_RESTART_KEY);
    if (!raw) return;
    this.d.db.kvSet(HEART_RESTART_KEY, "");
    let pending: PendingRestart;
    try {
      pending = PendingRestart.parse(JSON.parse(raw));
    } catch (e) {
      this.problem(e, "reading the restart a heart action asked for");
      return;
    }
    const { version } = await this.build;
    const sessions = this.d.supervisor
      ? "Running sessions were reattached"
      : "Sessions ran in the heart's process and ended with it";
    const cards = resumed.length > 0 ? `; ${resumed.length} card(s) resume where they stopped` : "";
    const what =
      pending.kind === "update"
        ? `The heart restarted after update_heart (${pending.undo}) and runs ${version}${pending.release && pending.release !== version ? `, not ${pending.release}: the update was rolled back` : ""}.`
        : `The heart restarted as restart_heart asked (${pending.undo}) and runs ${version}.`;
    this.noteForHead(pending.project, `${what} ${sessions}${cards}.`, pending.chat ?? undefined);
  }

  /** run_doctor's real checks: doctor's, and the isolation test of every enabled runtime (it spends a few tokens). */
  async runDoctor(this: Heart): Promise<DoctorResult> {
    const settings = this.d.settings.get();
    const home = homedir();
    const runtimes: IsolatedRuntime[] = [
      "claude",
      ...(settings.runtimes.codex.enabled ? (["codex"] as const) : []),
      ...(settings.runtimes.acp.enabled ? (["acp"] as const) : []),
    ];
    return heartDoctor({
      checks: () => [
        ...homeChecks(process.env, plistPath(home)),
        ...stateVolumeChecks(this.d.paths.home, { expectedId: expectedHomeId(process.env, plistPath(home)) }),
        ...replicaChecks(this.d.paths.db, replicaDir(settings.state.replicaDir), {
          intervalSeconds: settings.state.replicaSeconds,
          snapshotDays: settings.state.snapshotDays,
        }),
      ],
      runtimes,
      isolation: (runtime) => runIsolationTest(runtime, this.d.paths, this.d.settings),
    });
  }

  // ---------- digest and undo (ADR 0026) ----------

  /** Take back a head action of the undo log; the head is told. */
  async undo(this: Heart, id: string): Promise<UndoEntry> {
    const entry = await undoAction(
      {
        log: this.undoLog,
        project: (slug) => this.projects.get(slug),
        findCard: (project, cardId) => this.findCard(project, cardId),
        running: (project, card) => this.running.has(`${project.slug}/${card.id}`),
        cancel: async (project, card, reason) => {
          await this.cancelCard(project, card, reason);
        },
        restore: async (project, card) => {
          await this.backend.updateCard(project, card);
          this.cacheCard(project.slug, card);
          this.runner.amend(project.slug, card);
          this.hub.publish(
            { type: "card.updated", project: project.slug, cardId: card.id, status: card.status },
            project.slug,
          );
        },
        retry: async (project, card, before, reason) => {
          if (before?.status === "backlog") {
            await this.setCardStatus(project, card, "backlog");
            return;
          }
          this.recovery.drop(project.slug, card.id);
          await this.runner.prepareRetry(project, card, reason);
          await this.setCardStatus(project, card, "ready");
        },
        setStatus: (project, card, status) => this.setCardStatus(project, card, status),
        comment: (project, card, body) =>
          this.backend
            .comment(project, card, body)
            .catch((e) => this.problem(e, `commenting on ${card.id}'s undo`)),
        reopenSweepItem: (undone) => this.reopenSweepItem(undone),
        operate: (action) => this.operate(null, action, "user", false),
        memory: (undone) => undoMemoryAction(this, undone),
      },
      id,
    );
    this.noteForHead(
      entry.project,
      `The user undid ${entry.id} (${entry.summary.split("\n")[0]}): ${entry.undoNote ?? ""}`,
    );
    this.hub.publish({ type: "digest.updated", project: entry.project }, entry.project);
    return entry;
  }
}
